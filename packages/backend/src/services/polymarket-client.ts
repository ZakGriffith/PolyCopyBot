import { config } from "../config/index.js";
import { RateLimiterManager } from "./rate-limiter.js";
import {
  PolymarketTrade,
  PolymarketMarket,
  PolymarketMarketSchema,
  GammaMarket,
  GammaMarketSchema,
  TradeSide,
} from "../types/index.js";
import { z } from "zod";
import { ClobClient } from "@polymarket/clob-client";
import { Wallet } from "@ethersproject/wallet";

/**
 * Cache Entry with TTL
 */
interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

/**
 * Centralized Polymarket API Client
 *
 * All Polymarket API calls MUST go through this client.
 * Implements rate limiting, caching, and error handling.
 */
export class PolymarketClient {
  private rateLimiter: RateLimiterManager;
  private priceCache: Map<string, CacheEntry<string>> = new Map();
  private marketCache: Map<string, CacheEntry<PolymarketMarket>> = new Map();
  private gammaMarketCache: Map<string, CacheEntry<GammaMarket>> = new Map();
  // Cache username -> proxy wallet mappings (permanent)
  private usernameToProxyWallet: Map<string, string> = new Map();
  // Cache failed lookups to avoid repeated API calls (5 min TTL)
  private failedLookups: Map<string, number> = new Map();
  private static FAILED_LOOKUP_TTL = 5 * 60 * 1000; // 5 minutes

  // Official Polymarket CLOB client for trading
  private clobClient: ClobClient | null = null;

  // Lightweight telemetry so we can empirically tune rate limits
  private telemetry = {
    startedAt: Date.now(),
    read: { count: 0, lastStatus: 0, lastLatencyMs: 0, rateLimited: 0 },
    trade: { count: 0, lastStatus: 0, lastLatencyMs: 0, rateLimited: 0 },
    last429: null as null | {
      at: string;
      kind: "read" | "trade";
      url: string;
      retryAfter: string | null;
      headers: Record<string, string>;
    },
  };

  private recordTelemetry(params: {
    kind: "read" | "trade";
    url: string;
    status: number;
    latencyMs: number;
    headers: Headers;
  }) {
    const bucket =
      params.kind === "read" ? this.telemetry.read : this.telemetry.trade;
    bucket.count++;
    bucket.lastStatus = params.status;
    bucket.lastLatencyMs = params.latencyMs;

    if (params.status === 429) {
      bucket.rateLimited++;
      const retryAfter = params.headers.get("retry-after");
      const headerDump: Record<string, string> = {};
      // Keep a small set of common limit headers if present
      for (const k of [
        "retry-after",
        "x-ratelimit-limit",
        "x-ratelimit-remaining",
        "x-ratelimit-reset",
        "ratelimit-limit",
        "ratelimit-remaining",
        "ratelimit-reset",
        "cf-ray",
      ]) {
        const v = params.headers.get(k);
        if (v) headerDump[k] = v;
      }
      this.telemetry.last429 = {
        at: new Date().toISOString(),
        kind: params.kind,
        url: params.url,
        retryAfter,
        headers: headerDump,
      };
    }
  }

  getTelemetry() {
    return {
      ...this.telemetry,
      uptimeSec: Math.floor((Date.now() - this.telemetry.startedAt) / 1000),
    };
  }

  constructor() {
    this.rateLimiter = new RateLimiterManager({
      read: config.rateLimits.read,
      trade: config.rateLimits.trade,
    });
  }

  private safeStringify(value: unknown, maxLen = 4000): string {
    try {
      const seen = new WeakSet<object>();
      const str = JSON.stringify(
        value,
        (_k, v) => {
          if (typeof v === "bigint") return v.toString();
          if (typeof v === "object" && v !== null) {
            if (seen.has(v as object)) return "[Circular]";
            seen.add(v as object);
          }
          if (typeof v === "function") return "[Function]";
          return v;
        },
        2,
      );
      return str.length > maxLen
        ? `${str.slice(0, maxLen)}\n...[truncated]`
        : str;
    } catch {
      return String(value);
    }
  }

  /**
   * Get or create the official ClobClient for trading
   */
  private getClobClient(): ClobClient {
    if (this.clobClient) {
      return this.clobClient;
    }

    if (!config.wallet.privateKey) {
      throw new Error("EXECUTION_WALLET_PRIVATE_KEY not configured");
    }
    if (
      !config.polymarket.apiKey ||
      !config.polymarket.apiSecret ||
      !config.polymarket.apiPassphrase
    ) {
      throw new Error("Polymarket API credentials not configured");
    }

    const wallet = new Wallet(config.wallet.privateKey);

    // For standard wallets (MetaMask, Rabby), use EOA signature.
    // If a proxy wallet is configured, pass it as funderAddress so the CLOB
    // uses the wallet that actually holds positions.
    this.clobClient = new ClobClient(
      config.polymarket.apiUrl, // "https://clob.polymarket.com"
      137, // Polygon chain ID
      wallet,
      {
        key: config.polymarket.apiKey,
        secret: config.polymarket.apiSecret,
        passphrase: config.polymarket.apiPassphrase,
      },
      0, // EOA signature type
      config.wallet.proxyAddress || undefined, // Use proxy wallet if configured
      undefined, // geoBlockToken
      true, // useServerTime
    );

    console.log(
      `[PolymarketClient] ClobClient initialized for wallet ${wallet.address}`,
    );
    if (config.wallet.proxyAddress) {
      console.log(
        `[PolymarketClient] Using proxy wallet as funderAddress: ${config.wallet.proxyAddress}`,
      );
    } else {
      console.log(`[PolymarketClient] Using pure EOA mode - no funderAddress`);
    }
    return this.clobClient;
  }

  // ==========================================================================
  // READ OPERATIONS (Watcher Only)
  // ==========================================================================

  /**
   * Fetch current positions for a wallet address OR username.
   *
   * Used by the watcher to estimate what % of a whale position was sold.
   * Data source: Polymarket Data API positions endpoint.
   */
  async getUserPositions(addressOrUsername: string): Promise<any[]> {
    const isAddress = addressOrUsername.toLowerCase().startsWith("0x");

    let proxyWallet: string;

    if (isAddress) {
      proxyWallet = addressOrUsername.toLowerCase();
    } else {
      const usernameLower = addressOrUsername.toLowerCase();
      const cached = this.usernameToProxyWallet.get(usernameLower);
      if (cached) {
        proxyWallet = cached;
      } else {
        // Avoid repeated failed lookups
        const failedAt = this.failedLookups.get(usernameLower);
        if (
          failedAt &&
          Date.now() - failedAt < PolymarketClient.FAILED_LOOKUP_TTL
        ) {
          return [];
        }

        const discovered = await this.discoverProxyWallet(addressOrUsername);
        if (discovered) {
          proxyWallet = discovered;
          this.usernameToProxyWallet.set(usernameLower, discovered);
          this.failedLookups.delete(usernameLower);
        } else {
          this.failedLookups.set(usernameLower, Date.now());
          return [];
        }
      }
    }

    await this.rateLimiter.acquireRead();

    try {
      const url = `https://data-api.polymarket.com/positions?user=${proxyWallet}`;
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        console.log(
          `[PolymarketClient] Positions API returned ${response.status}`,
        );
        return [];
      }

      const data = (await response.json()) as any;
      const positions = data.value || data;

      if (!Array.isArray(positions)) {
        console.log(
          "[PolymarketClient] Unexpected positions response format:",
          typeof data,
        );
        return [];
      }

      return positions;
    } catch (error) {
      console.error(
        `[PolymarketClient] Error fetching positions for ${addressOrUsername}:`,
        error,
      );
      return [];
    }
  }

  /**
   * Fetch recent trades for a wallet address OR username
   * Uses the Polymarket Data API activity endpoint for user-specific trades
   *
   * The "addressOrUsername" can be:
   * - A proxy wallet address (0x...) - uses /activity endpoint directly
   * - A Polymarket username - first discovers proxy wallet, then uses /activity
   */
  async getTradesByAddress(
    addressOrUsername: string,
    options: {
      limit?: number;
      cursor?: string;
    } = {},
  ): Promise<PolymarketTrade[]> {
    const limit = options.limit || 50;
    const isAddress = addressOrUsername.toLowerCase().startsWith("0x");

    let proxyWallet: string;

    if (isAddress) {
      // Already have proxy wallet
      proxyWallet = addressOrUsername.toLowerCase();
    } else {
      // Need to look up proxy wallet from username
      const usernameLower = addressOrUsername.toLowerCase();
      const cached = this.usernameToProxyWallet.get(usernameLower);
      if (cached) {
        proxyWallet = cached;
      } else {
        // Check if we recently failed to find this username (avoid repeated API calls)
        const failedAt = this.failedLookups.get(usernameLower);
        if (
          failedAt &&
          Date.now() - failedAt < PolymarketClient.FAILED_LOOKUP_TTL
        ) {
          // Skip - we already tried recently and failed
          return [];
        }

        // Try to discover proxy wallet by scanning recent trades
        const discovered = await this.discoverProxyWallet(addressOrUsername);
        if (discovered) {
          proxyWallet = discovered;
          this.usernameToProxyWallet.set(usernameLower, discovered);
          this.failedLookups.delete(usernameLower); // Clear any failed status
          console.log(
            `[PolymarketClient] Discovered proxy wallet for ${addressOrUsername}: ${discovered}`,
          );
        } else {
          // Cache the failure to avoid repeated lookups
          this.failedLookups.set(usernameLower, Date.now());
          console.log(
            `[PolymarketClient] Could not find proxy wallet for username "${addressOrUsername}". Will retry in 5 minutes.`,
          );
          return [];
        }
      }
    }

    // Now fetch trades using the /activity endpoint
    await this.rateLimiter.acquireRead();

    try {
      const url = `https://data-api.polymarket.com/activity?user=${proxyWallet}&limit=${limit}`;
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        console.log(
          `[PolymarketClient] Activity API returned ${response.status}`,
        );
        return [];
      }

      const data = (await response.json()) as any;
      const trades = data.value || data;

      if (!Array.isArray(trades)) {
        console.log(
          "[PolymarketClient] Unexpected response format:",
          typeof data,
        );
        return [];
      }

      // Filter to only TRADE type activities
      const tradeActivities = trades.filter(
        (item: any) => item.type === "TRADE",
      );

      if (tradeActivities.length > 0) {
        console.log(
          `[PolymarketClient] Found ${tradeActivities.length} trades for ${addressOrUsername}`,
        );
      }

      return tradeActivities.map((item: any) => ({
        id:
          item.transactionHash ||
          `${item.timestamp}-${Math.random().toString(36).substr(2, 9)}`,
        taker: item.proxyWallet || proxyWallet,
        maker: item.maker,
        market: item.conditionId || item.slug,
        asset_id: item.asset,
        side: (item.side || "BUY").toUpperCase(),
        price: String(item.price || "0.5"),
        size: String(item.size || "0"),
        timestamp: item.timestamp
          ? new Date(item.timestamp * 1000).toISOString()
          : new Date().toISOString(),
        transaction_hash: item.transactionHash,
        // Extra fields for enrichment
        _title: item.title,
        _slug: item.slug,
        _outcome: item.outcome,
        _username: item.name, // Store username for reference
      }));
    } catch (error) {
      console.error(
        `[PolymarketClient] Error fetching trades for ${addressOrUsername}:`,
        error,
      );
      return [];
    }
  }

  /**
   * Discover a user's proxy wallet by scanning recent trades for their username
   */
  private async discoverProxyWallet(username: string): Promise<string | null> {
    await this.rateLimiter.acquireRead();

    try {
      // Scan recent trades to find this username
      const url = `https://data-api.polymarket.com/trades?limit=200`;
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        return null;
      }

      const data = (await response.json()) as any;
      const trades = data.value || data;

      if (!Array.isArray(trades)) {
        return null;
      }

      // Find a trade with this username
      const usernameLower = username.toLowerCase();
      const match = trades.find(
        (item: any) => (item.name || "").toLowerCase() === usernameLower,
      );

      if (match && match.proxyWallet) {
        return match.proxyWallet.toLowerCase();
      }

      return null;
    } catch (error) {
      console.error(
        `[PolymarketClient] Error discovering proxy wallet for ${username}:`,
        error,
      );
      return null;
    }
  }

  /**
   * Manually set a username -> proxy wallet mapping
   * Useful when the mapping is known from the frontend or database
   */
  setProxyWalletMapping(username: string, proxyWallet: string): void {
    this.usernameToProxyWallet.set(
      username.toLowerCase(),
      proxyWallet.toLowerCase(),
    );
  }

  /**
   * Fetch market metadata by condition ID
   */
  async getMarket(conditionId: string): Promise<PolymarketMarket | null> {
    // Check cache first
    const cached = this.marketCache.get(conditionId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    await this.rateLimiter.acquireRead();

    const url = `${config.polymarket.apiUrl}/markets/${conditionId}`;

    try {
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: this.getReadHeaders(),
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`Failed to fetch market: ${response.status}`);
      }

      const data = await response.json();
      const market = PolymarketMarketSchema.safeParse(data);

      if (!market.success) {
        console.error(
          "[PolymarketClient] Invalid market response:",
          market.error,
        );
        return null;
      }

      // Cache the market
      this.marketCache.set(conditionId, {
        data: market.data,
        expiresAt: Date.now() + config.polling.marketCacheTtlMs,
      });

      return market.data;
    } catch (error) {
      console.error(
        `[PolymarketClient] Error fetching market ${conditionId}:`,
        error,
      );
      throw error;
    }
  }

  /**
   * Check if a market has resolved and get the winning outcome
   * @param marketId - The market condition ID
   * @param outcomeId - Optional: the token ID we hold (more reliable for querying)
   */
  async getMarketResolution(
    marketId: string,
    outcomeId?: string,
  ): Promise<{
    resolved: boolean;
    winningOutcome: string | null;
    conditionId?: string;
  }> {
    try {
      // Try gamma API - prefer querying by outcomeId (token ID) as it's more reliable
      const gammaMarket = outcomeId
        ? await this.getGammaMarketByTokenId(outcomeId)
        : await this.getGammaMarket(marketId);

      if (gammaMarket) {
        // Check if market is resolved - look for closed=true AND (umaResolutionStatus="resolved" OR automaticallyResolved=true)
        const isResolved =
          gammaMarket.closed === true &&
          (gammaMarket.umaResolutionStatus === "resolved" ||
            gammaMarket.automaticallyResolved === true);

        // Find winning outcome from outcomePrices and clobTokenIds (both are JSON strings)
        let winningOutcome: string | null = null;
        if (
          isResolved &&
          gammaMarket.outcomePrices &&
          gammaMarket.clobTokenIds
        ) {
          try {
            // Parse the JSON string arrays
            const prices = JSON.parse(gammaMarket.outcomePrices) as string[];
            const tokenIds = JSON.parse(gammaMarket.clobTokenIds) as string[];

            // Find the index with price close to 1 (the winner)
            for (let i = 0; i < prices.length; i++) {
              const price = parseFloat(prices[i] || "0");
              if (price > 0.99) {
                winningOutcome = tokenIds[i] || null;
                console.log(
                  `[PolymarketClient] Market ${gammaMarket.slug || marketId} resolved, winner token: ${winningOutcome?.substring(0, 20)}...`,
                );
                break;
              }
            }
          } catch (parseErr) {
            console.error(
              "[PolymarketClient] Error parsing outcome data:",
              parseErr,
            );
          }
        }

        return {
          resolved: isResolved,
          winningOutcome,
          conditionId: gammaMarket.conditionId,
        };
      }

      return { resolved: false, winningOutcome: null };
    } catch (error) {
      console.error(
        `[PolymarketClient] Error checking market resolution:`,
        error,
      );
      return { resolved: false, winningOutcome: null };
    }
  }

  /**
   * Fetch market info from Gamma API by token ID (most reliable method)
   */
  async getGammaMarketByTokenId(tokenId: string): Promise<GammaMarket | null> {
    // Check cache first
    const cacheKey = `token:${tokenId}`;
    const cached = this.gammaMarketCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    await this.rateLimiter.acquireRead();

    const url = `${config.polymarket.gammaUrl}/markets?clob_token_ids=${tokenId}`;

    try {
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(
          `Failed to fetch gamma market by token: ${response.status}`,
        );
      }

      const data = await response.json();
      const markets = z.array(GammaMarketSchema).safeParse(data);

      if (!markets.success || markets.data.length === 0) {
        return null;
      }

      const market = markets.data[0]!;

      // Cache by both token ID and conditionId
      this.gammaMarketCache.set(cacheKey, {
        data: market,
        expiresAt: Date.now() + config.polling.marketCacheTtlMs,
      });
      this.gammaMarketCache.set(market.conditionId, {
        data: market,
        expiresAt: Date.now() + config.polling.marketCacheTtlMs,
      });

      return market;
    } catch (error) {
      console.error(
        `[PolymarketClient] Error fetching gamma market by token ${tokenId}:`,
        error,
      );
      return null;
    }
  }

  /**
   * Return cached Gamma market data if available and not expired, without making an API call.
   */
  getCachedGammaMarket(conditionId: string): GammaMarket | null {
    const cached = this.gammaMarketCache.get(conditionId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    return null;
  }

  /**
   * Fetch market info from Gamma API (more detailed)
   * The conditionId parameter is our marketId which equals the Polymarket condition_id
   */
  async getGammaMarket(conditionId: string): Promise<GammaMarket | null> {
    // Check cache first
    const cached = this.gammaMarketCache.get(conditionId);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    await this.rateLimiter.acquireRead();

    // Query by conditionId - the API uses camelCase
    const url = `${config.polymarket.gammaUrl}/markets?conditionId=${conditionId}`;

    try {
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`Failed to fetch gamma market: ${response.status}`);
      }

      const data = await response.json();
      const markets = z.array(GammaMarketSchema).safeParse(data);

      if (!markets.success || markets.data.length === 0) {
        // Try alternative query format with snake_case
        return this.getGammaMarketFallback(conditionId);
      }

      // Find the market that matches our conditionId exactly - DO NOT fallback to random market
      const market = markets.data.find((m) => m.conditionId === conditionId);

      if (!market) {
        console.warn(
          `[PolymarketClient] No exact match for conditionId ${conditionId}, trying fallback`,
        );
        return this.getGammaMarketFallback(conditionId);
      }

      // Cache the market
      this.gammaMarketCache.set(conditionId, {
        data: market,
        expiresAt: Date.now() + config.polling.marketCacheTtlMs,
      });

      return market;
    } catch (error) {
      console.error(
        `[PolymarketClient] Error fetching gamma market ${conditionId}:`,
        error,
      );
      // Try fallback
      return this.getGammaMarketFallback(conditionId);
    }
  }

  /**
   * Fallback method using condition_id (snake_case)
   */
  private async getGammaMarketFallback(
    conditionId: string,
  ): Promise<GammaMarket | null> {
    const url = `${config.polymarket.gammaUrl}/markets?condition_id=${conditionId}`;

    try {
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) return null;

      const data = await response.json();
      const markets = z.array(GammaMarketSchema).safeParse(data);

      if (!markets.success || markets.data.length === 0) {
        return null;
      }

      // Find the market that matches our conditionId exactly
      const market = markets.data.find((m) => m.conditionId === conditionId);

      if (market) {
        this.gammaMarketCache.set(conditionId, {
          data: market,
          expiresAt: Date.now() + config.polling.marketCacheTtlMs,
        });
      }

      return market || null;
    } catch (error) {
      console.error(
        `[PolymarketClient] Fallback also failed for ${conditionId}:`,
        error,
      );
      return null;
    }
  }

  /**
   * Fetch current price for a token
   */
  async getPrice(
    tokenId: string,
    side: "buy" | "sell" = "buy",
  ): Promise<string | null> {
    // Check cache first
    const cacheKey = `${tokenId}-${side}`;
    const cached = this.priceCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }

    await this.rateLimiter.acquireRead();

    // Use the /price endpoint with token_id and side parameters
    const url = `${config.polymarket.apiUrl}/price?token_id=${tokenId}&side=${side}`;

    try {
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: this.getReadHeaders(),
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        // 404 happens for delisted/invalid token IDs (common when looking at older trades).
        // Treat as "price unavailable" instead of throwing/logging noisy stack traces.
        if (response.status === 404) {
          return null;
        }
        throw new Error(`Failed to fetch price: ${response.status}`);
      }

      const data = (await response.json()) as any;

      // Response is { price: "0.xx" }
      const price = data.price;
      if (typeof price !== "string" && typeof price !== "number") {
        return null;
      }

      const priceStr = String(price);

      // Cache the price with short TTL
      this.priceCache.set(cacheKey, {
        data: priceStr,
        expiresAt: Date.now() + config.polling.priceCacheTtlMs,
      });

      return priceStr;
    } catch (error) {
      // Keep noise down for common cases (e.g., 404 handled above).
      console.error(
        `[PolymarketClient] Error fetching price for ${tokenId}:`,
        error,
      );
      return null;
    }
  }

  /**
   * Fetch multiple prices at once
   */
  async getPrices(tokenIds: string[]): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const uncachedIds: string[] = [];

    // Check cache first
    for (const tokenId of tokenIds) {
      const cached = this.priceCache.get(tokenId);
      if (cached && cached.expiresAt > Date.now()) {
        result.set(tokenId, cached.data);
      } else {
        uncachedIds.push(tokenId);
      }
    }

    if (uncachedIds.length === 0) {
      return result;
    }

    await this.rateLimiter.acquireRead();

    const url = `${config.polymarket.apiUrl}/prices?token_ids=${uncachedIds.join(",")}`;

    try {
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: this.getReadHeaders(),
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch prices: ${response.status}`);
      }

      const data = (await response.json()) as Record<string, unknown>;

      for (const tokenId of uncachedIds) {
        const price = data[tokenId];
        if (typeof price === "string" || typeof price === "number") {
          const priceStr = String(price);
          result.set(tokenId, priceStr);
          this.priceCache.set(tokenId, {
            data: priceStr,
            expiresAt: Date.now() + config.polling.priceCacheTtlMs,
          });
        }
      }

      return result;
    } catch (error) {
      console.error(`[PolymarketClient] Error fetching prices:`, error);
      throw error;
    }
  }

  // ==========================================================================
  // TRADE OPERATIONS (Execution Engine Only)
  // ==========================================================================

  /**
   * Place a market order using the official Polymarket CLOB client
   */
  async placeOrder(params: {
    tokenId: string;
    side: TradeSide;
    size: string;
    price?: string; // Optional limit price
    forceLive?: boolean; // Override dry run check (for test trades)
  }): Promise<{
    orderId: string;
    status: string;
    filledSize?: string;
    avgPrice?: string;
  }> {
    // Check database setting for dry run mode, unless forceLive is true
    const { getSystemService } = await import("./system.js");
    const settings = await getSystemService().getSettings();

    // Get trade execution mode (handle legacy "MARKET" -> "MARKET_FOK")
    // Cast to string first since DB may contain legacy "MARKET" value
    const rawMode = (settings.tradeExecutionMode as string) || "LIMIT";
    let executionMode: "LIMIT" | "MARKET_FOK" | "MARKET_FAK" =
      rawMode === "MARKET" ? "MARKET_FOK" : (rawMode as "LIMIT" | "MARKET_FOK" | "MARKET_FAK");

    if (settings.dryRunMode && !params.forceLive) {
      // =========================================================================
      // DRY-RUN SIMULATION
      // =========================================================================
      // Simulate realistic API latency for live trading
      // Based on typical Polymarket API behavior:
      // - Normal: 200-400ms (network + order matching)
      // - Busy: 500-1000ms (queue delays)
      // - Spike: 1-2s (rare, high load)
      const simulateLatency = async (): Promise<number> => {
        const rand = Math.random();
        let latencyMs: number;

        if (rand < 0.7) {
          // 70% normal: 200-400ms
          latencyMs = 200 + Math.random() * 200;
        } else if (rand < 0.9) {
          // 20% busy: 400-800ms
          latencyMs = 400 + Math.random() * 400;
        } else if (rand < 0.98) {
          // 8% slow: 800-1500ms
          latencyMs = 800 + Math.random() * 700;
        } else {
          // 2% spike: 1500-2500ms
          latencyMs = 1500 + Math.random() * 1000;
        }

        await new Promise((resolve) => setTimeout(resolve, latencyMs));
        return Math.round(latencyMs);
      };

      const startTime = Date.now();
      const isBuy = params.side.toUpperCase() === "BUY";

      // Get current market price for reference
      const currentPrice = await this.getPrice(
        params.tokenId,
        params.side.toLowerCase() as "buy" | "sell",
      );

      if (!currentPrice) {
        console.error(
          "[PolymarketClient] DRY RUN - Could not fetch market price",
        );
        return {
          orderId: `dry-run-${Date.now()}`,
          status: "failed",
          filledSize: "0",
          avgPrice: undefined,
        };
      }

      const whalePriceNum = parseFloat(params.price || currentPrice);
      const marketPriceNum = parseFloat(currentPrice);

      // Calculate price difference from whale's trade
      const priceDiff = marketPriceNum - whalePriceNum;
      const priceDiffPct =
        whalePriceNum > 0 ? (priceDiff / whalePriceNum) * 100 : 0;

      // Determine if price moved against us
      const isUnfavorable = isBuy ? priceDiff > 0 : priceDiff < 0;
      const priceDirection = isBuy
        ? priceDiff > 0
          ? "WORSE (paying more)"
          : priceDiff < 0
            ? "BETTER (paying less)"
            : "SAME"
        : priceDiff > 0
          ? "BETTER (selling higher)"
          : priceDiff < 0
            ? "WORSE (selling lower)"
            : "SAME";

      // Simulate order execution latency (skip when DRY_RUN_SIMULATE_LATENCY is disabled)
      const simulatedLatencyMs = config.safety.dryRunSimulateLatency
        ? await simulateLatency()
        : 0;
      const totalLatencyMs = Date.now() - startTime;

      if (executionMode === "MARKET_FOK" || executionMode === "MARKET_FAK") {
        // =========================================================================
        // MARKET ORDER SIMULATION (FOK or FAK)
        // =========================================================================
        // Market orders sweep the orderbook and can experience slippage
        // We simulate this by adding random slippage to the fill price

        // Slippage simulation based on order size and market conditions
        // Small orders: 0-0.5% slippage
        // Medium orders: 0.5-2% slippage
        // Large orders: 1-5% slippage
        const sizeNum = parseFloat(params.size);
        let slippagePct: number;
        const slippageRand = Math.random();

        if (sizeNum < 10) {
          // Small order: 0-0.5%
          slippagePct = slippageRand * 0.5;
        } else if (sizeNum < 50) {
          // Medium order: 0.5-2%
          slippagePct = 0.5 + slippageRand * 1.5;
        } else {
          // Large order: 1-5%
          slippagePct = 1 + slippageRand * 4;
        }

        // For BUY, slippage means paying MORE (price goes up)
        // For SELL, slippage means getting LESS (price goes down)
        const slippageMultiplier = isBuy
          ? 1 + slippagePct / 100
          : 1 - slippagePct / 100;

        const simulatedFillPrice = marketPriceNum * slippageMultiplier;

        // FAK can have partial fills - simulate 70-100% fill rate
        const isFAK = executionMode === "MARKET_FAK";
        const fillRate = isFAK ? 0.7 + Math.random() * 0.3 : 1.0; // FAK: 70-100%, FOK: 100%
        const filledSize = (sizeNum * fillRate).toFixed(8);

        console.log(`[PolymarketClient] DRY RUN - MARKET ORDER (${executionMode}):`, {
          mode: executionMode,
          orderType: isFAK ? "FAK (Fill and Kill)" : "FOK (Fill or Kill)",
          side: params.side,
          requestedSize: params.size,
          filledSize: filledSize,
          fillRate: `${(fillRate * 100).toFixed(1)}%`,
          whalePrice: `$${whalePriceNum.toFixed(4)}`,
          currentMarketPrice: `$${marketPriceNum.toFixed(4)}`,
          slippagePct: `${slippagePct.toFixed(2)}%`,
          simulatedFillPrice: `$${simulatedFillPrice.toFixed(4)}`,
          priceDifference: `${priceDiff >= 0 ? "+" : ""}$${priceDiff.toFixed(4)} (${priceDiffPct >= 0 ? "+" : ""}${priceDiffPct.toFixed(2)}%)`,
          priceDirection,
          isUnfavorable,
          simulatedLatencyMs,
          totalLatencyMs,
        });

        return {
          orderId: `dry-run-market-${executionMode.toLowerCase()}-${Date.now()}`,
          status: "simulated",
          filledSize: filledSize,
          avgPrice: simulatedFillPrice.toFixed(8), // Fill price includes slippage
        };
      } else {
        // =========================================================================
        // LIMIT ORDER SIMULATION (FAK with spread-aware pricing)
        // =========================================================================
        // If a price was provided (from executor's spread placement), use it
        // as the fill price. Otherwise fall back to current market price.
        const fillPrice = params.price ? parseFloat(params.price) : marketPriceNum;

        console.log("[PolymarketClient] DRY RUN - FAK LIMIT ORDER:", {
          mode: "LIMIT",
          orderType: "FAK (Fill and Kill at limit price)",
          side: params.side,
          size: params.size,
          limitPrice: params.price ? `$${parseFloat(params.price).toFixed(4)}` : "N/A (using market)",
          whalePrice: `$${whalePriceNum.toFixed(4)}`,
          currentMarketPrice: `$${marketPriceNum.toFixed(4)}`,
          fillPrice: `$${fillPrice.toFixed(4)}`,
          priceDifference: `${priceDiff >= 0 ? "+" : ""}$${priceDiff.toFixed(4)} (${priceDiffPct >= 0 ? "+" : ""}${priceDiffPct.toFixed(2)}%)`,
          priceDirection,
          isUnfavorable,
          simulatedLatencyMs,
          totalLatencyMs,
        });

        return {
          orderId: `dry-run-fak-limit-${Date.now()}`,
          status: "simulated",
          filledSize: params.size, // Assume full fill for FAK at bid/ask
          avgPrice: fillPrice.toFixed(8),
        };
      }
    }

    await this.rateLimiter.acquireTrade();

    const isBuy = params.side.toUpperCase() === "BUY";

    console.log(`[PolymarketClient] Placing LIVE order via official SDK:`, {
      tokenId: params.tokenId,
      side: params.side,
      size: params.size,
      price: params.price,
      executionMode,
    });

    try {
      const client = this.getClobClient();
      const size = parseFloat(params.size);
      // SDK uses string enum: "BUY" or "SELL" - cast to any to avoid SDK type mismatch
      const side = params.side.toUpperCase() as any;

      let result: any;

      if (executionMode === "MARKET_FOK" || executionMode === "MARKET_FAK") {
        // =========================================================================
        // MARKET ORDER (FOK or FAK)
        // =========================================================================
        // FOK (Fill or Kill): Must fill 100% immediately or cancel entirely
        // FAK (Fill and Kill / IOC): Fill what's available, cancel the rest
        //
        // Uses createAndPostMarketOrder which is a true market order
        // - For BUY: amount = USD to spend (SDK calculates shares from orderbook)
        // - For SELL: amount = shares to sell
        // - No price = SDK uses best available price

        // Get current price to calculate USD amount for BUY orders
        const currentPrice = await this.getPrice(
          params.tokenId,
          params.side.toLowerCase() as "buy" | "sell",
        );
        if (!currentPrice) {
          throw new Error("Could not fetch current price for market order");
        }

        // For BUY: convert shares to USD amount (shares * price = USD)
        // For SELL: use shares directly
        const amount = isBuy
          ? size * parseFloat(currentPrice) // USD to spend
          : size; // Shares to sell

        // Determine order type for SDK
        const orderType = executionMode === "MARKET_FAK" ? "FAK" : "FOK";

        const order: any = {
          tokenID: params.tokenId,
          // No price! True market order - SDK finds best available
          amount: amount,
          side: side,
          orderType: orderType, // FOK or FAK
        };
        console.log(
          `[PolymarketClient] Creating MARKET order (${orderType}):`,
          {
            ...order,
            note: isBuy
              ? `Spending ~$${amount.toFixed(2)} USD`
              : `Selling ${amount} shares`,
            orderTypeExplained:
              orderType === "FOK"
                ? "Fill or Kill - must fill 100% or cancel"
                : "Fill and Kill - fill what's available, cancel rest",
          },
        );
        result = await client.createAndPostMarketOrder(order);
      } else if (params.price) {
        // =========================================================================
        // LIMIT ORDER with FAK (Fill and Kill) - price-protected immediate fill
        // =========================================================================
        // FAK at a limit price = fill what's available at this price or better,
        // cancel any unfilled remainder. No stale orders sitting on the book.
        const order: any = {
          tokenID: params.tokenId,
          price: parseFloat(params.price),
          amount: size,
          side: side,
          orderType: "FAK",
        };
        console.log(
          `[PolymarketClient] Creating FAK limit order at $${params.price}:`,
          {
            ...order,
            orderTypeExplained:
              "FAK - fill at limit price or better, cancel remainder",
          },
        );
        result = await client.createAndPostMarketOrder(order);
      } else {
        // =========================================================================
        // LIMIT MODE but no price specified - fetch current price first
        // =========================================================================
        // This is the "safe" approach: we know what price we're targeting
        const currentPrice = await this.getPrice(
          params.tokenId,
          params.side.toLowerCase() as "buy" | "sell",
        );
        if (!currentPrice) {
          throw new Error("Could not fetch current price for order");
        }
        // Use FAK for LIMIT fallback to allow partial fills (more graceful than FOK)
        // This ensures liquidations can partially fill instead of failing entirely
        // Since we're in LIMIT mode here, default to FAK for better partial fill behavior
        const fallbackOrderType = "FAK";
        
        // createAndPostMarketOrder uses 'amount' not 'size'
        const order: any = {
          tokenID: params.tokenId,
          price: parseFloat(currentPrice),
          amount: size,
          side: side,
          orderType: fallbackOrderType,
        };
        console.log(
          `[PolymarketClient] Creating limit-style market order at price ${currentPrice}:`,
          {
            ...order,
            orderTypeExplained: "Fill and Kill (FAK) - fill what's available, cancel rest",
          },
        );
        result = await client.createAndPostMarketOrder(order);
      }

      // The SDK may return either:
      // - a payload object (order fields directly), OR
      // - an HTTP response wrapper (e.g. axios-style) with { status: number, data: payload }
      const httpStatus =
        typeof result?.status === "number"
          ? (result.status as number)
          : undefined;
      const payload = httpStatus !== undefined ? result?.data : result;

      if (httpStatus !== undefined && httpStatus >= 400) {
        // Surface the real error instead of treating it like an executed trade.
        const errorPayload =
          payload ??
          result?.error ??
          result?.data?.error ??
          result?.response?.data ??
          result;
        const detail = {
          order: {
            tokenId: params.tokenId,
            side: params.side,
            size: params.size,
            price: params.price,
          },
          httpStatus,
          statusText: result?.statusText,
          error: errorPayload,
          // include a small slice of the raw wrapper for debugging
          wrapperKeys:
            result && typeof result === "object"
              ? Object.keys(result)
              : undefined,
        };
        throw new Error(`CLOB ${httpStatus}: ${this.safeStringify(detail)}`);
      }

      console.log(`[PolymarketClient] Order response payload:`, payload);

      return {
        orderId:
          payload?.orderID ||
          payload?.orderId ||
          payload?.id ||
          payload?.order_id ||
          `order-${Date.now()}`,
        // NOTE: status is order status, not HTTP status.
        status: String(payload?.status || "placed"),
        filledSize:
          payload?.filled_size?.toString?.() ||
          payload?.filledSize?.toString?.() ||
          payload?.size?.toString?.(),
        avgPrice:
          payload?.avg_fill_price?.toString?.() ||
          payload?.avgPrice?.toString?.() ||
          payload?.price?.toString?.() ||
          (params.price ? String(params.price) : undefined),
      };
    } catch (error) {
      // Try to extract useful HTTP info if the SDK threw an HTTP-ish error
      const anyErr = error as any;
      const status = anyErr?.response?.status;
      const data = anyErr?.response?.data;
      if (typeof status === "number") {
        const detail = {
          order: {
            tokenId: params.tokenId,
            side: params.side,
            size: params.size,
            price: params.price,
          },
          httpStatus: status,
          statusText: anyErr?.response?.statusText,
          data,
          message: anyErr?.message,
        };
        throw new Error(`CLOB ${status}: ${this.safeStringify(detail)}`);
      }

      console.error("[PolymarketClient] Error placing order:", error);
      throw error;
    }
  }

  /**
   * Cancel an order
   */
  async cancelOrder(orderId: string): Promise<boolean> {
    // Use DB setting for dry run mode (matches placeOrder behavior)
    const { getSystemService } = await import("./system.js");
    const settings = await getSystemService().getSettings();
    if (settings.dryRunMode) {
      console.log("[PolymarketClient] DRY RUN - Would cancel order:", orderId);
      return true;
    }

    await this.rateLimiter.acquireTrade();

    const url = `${config.polymarket.apiUrl}/orders/${orderId}`;

    try {
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "DELETE",
        headers: this.getL2AuthHeaders("DELETE", `/orders/${orderId}`, ""),
      });
      this.recordTelemetry({
        kind: "trade",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      return response.ok;
    } catch (error) {
      console.error(
        `[PolymarketClient] Error canceling order ${orderId}:`,
        error,
      );
      throw error;
    }
  }

  /**
   * Get order status
   */
  async getOrderStatus(orderId: string): Promise<{
    status: string;
    filledSize?: string;
    avgPrice?: string;
  } | null> {
    await this.rateLimiter.acquireRead();

    const url = `${config.polymarket.apiUrl}/orders/${orderId}`;

    try {
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "GET",
        headers: this.getReadHeaders(),
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        if (response.status === 404) return null;
        throw new Error(`Failed to get order status: ${response.status}`);
      }

      const data = (await response.json()) as any;

      return {
        status: data.status,
        filledSize: data.filled_size,
        avgPrice: data.avg_fill_price,
      };
    } catch (error) {
      console.error(
        `[PolymarketClient] Error getting order status ${orderId}:`,
        error,
      );
      throw error;
    }
  }

  /**
   * Redeem a position (after market settlement)
   */
  async redeemPosition(params: {
    conditionId: string;
    outcomeIndex: number;
  }): Promise<{
    success: boolean;
    transactionHash?: string;
  }> {
    // Use DB setting for dry run mode (matches placeOrder behavior)
    const { getSystemService } = await import("./system.js");
    const settings = await getSystemService().getSettings();
    if (settings.dryRunMode) {
      console.log(
        "[PolymarketClient] DRY RUN - Would redeem position:",
        params,
      );
      return { success: true, transactionHash: `dry-run-${Date.now()}` };
    }

    await this.rateLimiter.acquireTrade();

    const url = `${config.polymarket.apiUrl}/redeem`;

    try {
      const body = JSON.stringify({
        condition_id: params.conditionId,
        outcome_index: params.outcomeIndex,
      });
      const path = "/redeem";
      const t0 = Date.now();
      const response = await fetch(url, {
        method: "POST",
        headers: this.getL2AuthHeaders("POST", path, body),
        body,
      });
      this.recordTelemetry({
        kind: "trade",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        const error = await response.text();
        throw new Error(`Failed to redeem: ${response.status} - ${error}`);
      }

      const data = (await response.json()) as any;

      return {
        success: true,
        transactionHash: data.transaction_hash,
      };
    } catch (error) {
      console.error("[PolymarketClient] Error redeeming position:", error);
      throw error;
    }
  }

  // ==========================================================================
  // UTILITY
  // ==========================================================================

  getRateLimiterStatus(): { read: number; trade: number } {
    return this.rateLimiter.getStatus();
  }

  getDetailedRateLimiterStatus(): {
    read: {
      available: number;
      max: number;
      refillRatePerSec: number;
      timeToFullMs: number;
      callsLastSecond: number;
      callsLast5Seconds: number;
      callsLast10Seconds: number;
      callsLastMinute: number;
      limitPerSecond: number;
      limitPerMinute: number;
      recentCallTimestamps: number[];
    };
    trade: {
      available: number;
      max: number;
      refillRatePerSec: number;
      timeToFullMs: number;
      callsLastSecond: number;
      callsLast5Seconds: number;
      callsLast10Seconds: number;
      callsLastMinute: number;
      limitPerSecond: number;
      limitPerMinute: number;
      recentCallTimestamps: number[];
    };
  } {
    return this.rateLimiter.getDetailedStatus();
  }

  clearCache(): void {
    this.priceCache.clear();
    this.marketCache.clear();
    this.gammaMarketCache.clear();
  }

  /**
   * Update price cache from realtime stream events.
   */
  updatePriceCache(
    tokenId: string,
    price: string,
    side: "buy" | "sell" | "mid" = "mid",
  ): void {
    const cacheKey = `${tokenId}-${side === "mid" ? "buy" : side}`;
    this.priceCache.set(cacheKey, {
      data: price,
      expiresAt: Date.now() + config.polling.priceCacheTtlMs,
    });
  }

  private getReadHeaders(): Record<string, string> {
    return {
      Accept: "application/json",
      "Content-Type": "application/json",
    };
  }

  /**
   * Generate L2 Auth headers with HMAC signature for Polymarket CLOB API
   * Based on py-clob-client implementation
   */
  private getL2AuthHeaders(
    method: string,
    path: string,
    body: string = "",
  ): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Content-Type": "application/json",
      // User-Agent to look like the official Python client
      "User-Agent": "py-clob-client/0.20.0",
    };

    // If no API credentials, return basic headers
    if (
      !config.polymarket.apiKey ||
      !config.polymarket.apiSecret ||
      !config.polymarket.apiPassphrase
    ) {
      console.warn("[PolymarketClient] Missing API credentials for L2 Auth");
      return headers;
    }

    if (!config.wallet.address) {
      console.warn(
        "[PolymarketClient] Missing wallet address for L2 Auth - set EXECUTION_WALLET_ADDRESS in .env",
      );
      return headers;
    }

    const timestamp = Math.floor(Date.now() / 1000).toString();

    // Build the message to sign: timestamp + method + path + body
    // Format from py-clob-client: timestamp + method + requestPath + body
    const message = timestamp + method.toUpperCase() + path + body;

    // Create HMAC-SHA256 signature using API secret
    const crypto = require("crypto");
    // Try with secret as-is (not base64 decoded) - Polymarket may expect this
    const signature = crypto
      .createHmac("sha256", config.polymarket.apiSecret)
      .update(message)
      .digest("base64");

    // Add L2 auth headers (matching py-clob-client format)
    headers["POLY_ADDRESS"] = config.wallet.address;
    headers["POLY_SIGNATURE"] = signature;
    headers["POLY_TIMESTAMP"] = timestamp;
    headers["POLY_API_KEY"] = config.polymarket.apiKey;
    headers["POLY_PASSPHRASE"] = config.polymarket.apiPassphrase;

    console.log(`[PolymarketClient] L2 Auth Debug:`);
    console.log(`  - Address: ${config.wallet.address}`);
    console.log(`  - API Key: ${config.polymarket.apiKey.substring(0, 15)}...`);
    console.log(`  - Timestamp: ${timestamp}`);
    console.log(`  - Method: ${method.toUpperCase()}`);
    console.log(`  - Path: ${path}`);
    console.log(`  - Body length: ${body.length}`);
    console.log(`  - Signature: ${signature.substring(0, 20)}...`);

    return headers;
  }

  /**
   * Get active markets for testing
   */
  async getActiveMarkets(limit: number = 5): Promise<any[]> {
    await this.rateLimiter.acquireRead();

    try {
      const url = `${config.polymarket.gammaUrl}/markets?closed=false&limit=${limit}`;
      const t0 = Date.now();
      const response = await fetch(url, {
        headers: this.getReadHeaders(),
      });
      this.recordTelemetry({
        kind: "read",
        url,
        status: response.status,
        latencyMs: Date.now() - t0,
        headers: response.headers,
      });

      if (!response.ok) {
        throw new Error(`Failed to fetch markets: ${response.status}`);
      }

      const data = (await response.json()) as any[];

      // Parse and return market info with outcomes
      return (data || []).map((market: any) => {
        const outcomes = market.outcomes
          ? typeof market.outcomes === "string"
            ? JSON.parse(market.outcomes)
            : market.outcomes
          : [];
        const tokens = market.clob_token_ids
          ? typeof market.clob_token_ids === "string"
            ? JSON.parse(market.clob_token_ids)
            : market.clob_token_ids
          : [];
        const prices = market.outcome_prices
          ? typeof market.outcome_prices === "string"
            ? JSON.parse(market.outcome_prices)
            : market.outcome_prices
          : [];

        return {
          question: market.question,
          slug: market.slug,
          conditionId: market.condition_id,
          // Combine outcomes with their tokenIds and prices
          outcomes: outcomes.map((name: string, i: number) => ({
            name,
            tokenId: tokens[i] || null,
            price: prices[i] || null,
          })),
        };
      });
    } catch (error) {
      console.error("[PolymarketClient] Error fetching active markets:", error);
      throw error;
    }
  }
}

// Singleton instance
let clientInstance: PolymarketClient | null = null;

export function getPolymarketClient(): PolymarketClient {
  if (!clientInstance) {
    clientInstance = new PolymarketClient();
  }
  return clientInstance;
}
