import { WebSocketProvider, JsonRpcProvider } from "@ethersproject/providers";
import { Contract } from "@ethersproject/contracts";
import { BigNumber } from "@ethersproject/bignumber";
import { db } from "../db/index.js";
import { watchedAddresses } from "../db/schema.js";
import { and, eq, isNull } from "drizzle-orm";
import { getWatcherService } from "./watcher.js";
import { getPolymarketClient } from "./polymarket-client.js";
import { config } from "../config/index.js";
import { PolymarketTrade } from "../types/index.js";

// Polymarket exchange contracts on Polygon
const CTF_EXCHANGE = "0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E";
const NEG_RISK_CTF_EXCHANGE =
  "0xC5d563A36AE78145C45a50134d48A1215220f80a";

// Minimal ABI — just the OrderFilled event (same on both contracts)
const ORDER_FILLED_ABI = [
  "event OrderFilled(bytes32 indexed orderHash, address indexed maker, address indexed taker, uint256 makerAssetId, uint256 takerAssetId, uint256 makerAmountFilled, uint256 takerAmountFilled, uint256 fee)",
];

type WatchedAddr = typeof watchedAddresses.$inferSelect;

export class OnchainWatcherService {
  private provider: WebSocketProvider | null = null;
  private httpProvider: JsonRpcProvider | null = null;
  private contracts: Contract[] = [];
  private running = false;
  private connected = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private addressRefreshTimer: NodeJS.Timeout | null = null;
  private lastProcessedBlock = 0;
  private lastEventAt: Date | null = null;
  private eventsProcessed = 0;
  private eventsMatched = 0;

  // proxy wallet (lowercased) -> DB row
  private watchedProxies: Map<string, WatchedAddr> = new Map();

  // token ID string -> conditionId (permanent cache, markets don't change)
  private tokenToMarketCache: Map<string, string> = new Map();

  // txHash:logIndex dedup set
  private processedEvents: Set<string> = new Set();
  private readonly MAX_PROCESSED_EVENTS = 10_000;

  async start(): Promise<void> {
    if (!config.onchainWatcher.enabled) {
      console.log("[OnchainWatcher] Disabled via config");
      return;
    }
    this.running = true;

    await this.loadWatchedAddresses();
    console.log(
      `[OnchainWatcher] Loaded ${this.watchedProxies.size} watched proxy wallets`,
    );

    // HTTP provider for backfill queries (more reliable than WSS for getLogs)
    this.httpProvider = new JsonRpcProvider(
      config.onchainWatcher.wssUrl.replace("wss://", "https://"),
      { chainId: 137, name: "matic" },
    );

    // connect() handles its own errors and schedules reconnect if needed
    await this.connect().catch(() => {});

    // Refresh watched addresses every 60s
    this.addressRefreshTimer = setInterval(
      () => this.refreshWatchedAddresses().catch(console.error),
      60_000,
    );
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.addressRefreshTimer) {
      clearInterval(this.addressRefreshTimer);
      this.addressRefreshTimer = null;
    }
    await this.cleanup();
    console.log("[OnchainWatcher] Stopped");
  }

  getStatus() {
    return {
      enabled: config.onchainWatcher.enabled,
      connected: this.connected,
      reconnectAttempt: this.reconnectAttempt,
      lastEventAt: this.lastEventAt,
      lastProcessedBlock: this.lastProcessedBlock,
      eventsProcessed: this.eventsProcessed,
      eventsMatched: this.eventsMatched,
      watchedAddressCount: this.watchedProxies.size,
      tokenCacheSize: this.tokenToMarketCache.size,
    };
  }

  // ---------------------------------------------------------------------------
  // Connection
  // ---------------------------------------------------------------------------

  private async connect(): Promise<void> {
    const wssUrl = config.onchainWatcher.wssUrl;
    console.log(`[OnchainWatcher] Connecting to ${wssUrl.substring(0, 50)}...`);

    try {
      this.provider = new WebSocketProvider(wssUrl, {
        chainId: 137,
        name: "matic",
      });

      // Wait for the provider to be fully ready (ethers v5 resolves .ready on connect)
      await this.provider.ready;

      this.connected = true;
      this.reconnectAttempt = 0;
      console.log("[OnchainWatcher] WebSocket connected");

      // Attach close/error handlers for reconnection
      const ws = (this.provider as any)._websocket;
      if (ws) {
        ws.on("close", () => {
          if (!this.connected) return; // Already handled
          this.connected = false;
          console.warn("[OnchainWatcher] WebSocket closed");
          this.scheduleReconnect();
        });

        ws.on("error", (err: Error) => {
          console.error("[OnchainWatcher] WebSocket error:", err.message);
        });
      }

      await this.subscribeToEvents();
      // Skip backfill — bot runs 24/7 so we won't miss events while connected,
      // and backfill burns through rate limiter tokens resolving token IDs.
      this.lastProcessedBlock = await this.httpProvider!.getBlockNumber();
    } catch (error) {
      console.error("[OnchainWatcher] Failed to connect:", error);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (!this.running) return;
    if (this.reconnectTimer) return;

    const maxMs = config.onchainWatcher.reconnectMaxMs;
    const delayMs = Math.min(maxMs, 2000 * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt++;

    console.log(
      `[OnchainWatcher] Reconnecting in ${delayMs}ms (attempt ${this.reconnectAttempt})`,
    );

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      await this.cleanup();
      await this.connect();
    }, delayMs);
  }

  private async cleanup(): Promise<void> {
    for (const contract of this.contracts) {
      contract.removeAllListeners();
    }
    this.contracts = [];
    if (this.provider) {
      try {
        await this.provider.destroy();
      } catch {
        // Ignore destroy errors on already-closed sockets
      }
      this.provider = null;
    }
    this.connected = false;
  }

  // ---------------------------------------------------------------------------
  // Event subscriptions
  // ---------------------------------------------------------------------------

  private async subscribeToEvents(): Promise<void> {
    const proxyAddresses = Array.from(this.watchedProxies.keys());

    if (proxyAddresses.length === 0) {
      console.log(
        "[OnchainWatcher] No watched proxy wallets yet, will subscribe when addresses are added",
      );
      return;
    }

    const exchanges = [
      new Contract(CTF_EXCHANGE, ORDER_FILLED_ABI, this.provider!),
      new Contract(NEG_RISK_CTF_EXCHANGE, ORDER_FILLED_ABI, this.provider!),
    ];
    this.contracts = exchanges;

    for (const exchange of exchanges) {
      const label =
        exchange.address === CTF_EXCHANGE ? "CTF" : "NegRisk";

      // Filter: watched wallet is the MAKER (topic[2])
      const makerFilter = exchange.filters.OrderFilled!(
        null,
        proxyAddresses,
        null,
      );
      exchange.on(makerFilter, (...args: any[]) =>
        this.handleOrderFilled(args, label).catch(console.error),
      );

      // Filter: watched wallet is the TAKER (topic[3])
      const takerFilter = exchange.filters.OrderFilled!(
        null,
        null,
        proxyAddresses,
      );
      exchange.on(takerFilter, (...args: any[]) =>
        this.handleOrderFilled(args, label).catch(console.error),
      );
    }

    console.log(
      `[OnchainWatcher] Subscribed to OrderFilled for ${proxyAddresses.length} wallets on 2 exchanges`,
    );
  }

  // ---------------------------------------------------------------------------
  // Event handling
  // ---------------------------------------------------------------------------

  private async handleOrderFilled(
    args: any[],
    exchangeLabel: string,
  ): Promise<void> {
    const receivedAt = new Date();

    // ethers v5: last arg from contract.on() is the Event object
    const event = args[args.length - 1];
    const {
      maker,
      taker,
      makerAssetId,
      takerAssetId,
      makerAmountFilled,
      takerAmountFilled,
      fee,
    } = event.args;
    const txHash: string = event.transactionHash;
    const logIndex: number = event.logIndex;
    const blockNumber: number = event.blockNumber;

    // Dedup by txHash:logIndex
    const eventKey = `${txHash}:${logIndex}`;
    if (this.processedEvents.has(eventKey)) return;
    this.processedEvents.add(eventKey);
    this.pruneProcessedEvents();

    this.eventsProcessed++;
    this.lastEventAt = receivedAt;
    this.lastProcessedBlock = Math.max(this.lastProcessedBlock, blockNumber);

    const makerLower: string = maker.toLowerCase();
    const takerLower: string = taker.toLowerCase();

    const makerMatch = this.watchedProxies.get(makerLower);
    const takerMatch = this.watchedProxies.get(takerLower);

    if (!makerMatch && !takerMatch) return;

    if (makerMatch) {
      await this.processForAddress(
        makerMatch,
        "maker",
        makerAssetId,
        takerAssetId,
        makerAmountFilled,
        takerAmountFilled,
        fee,
        txHash,
        logIndex,
        blockNumber,
        receivedAt,
        exchangeLabel,
      );
    }

    if (takerMatch) {
      await this.processForAddress(
        takerMatch,
        "taker",
        makerAssetId,
        takerAssetId,
        makerAmountFilled,
        takerAmountFilled,
        fee,
        txHash,
        logIndex,
        blockNumber,
        receivedAt,
        exchangeLabel,
      );
    }
  }

  private async processForAddress(
    address: WatchedAddr,
    role: "maker" | "taker",
    makerAssetId: BigNumber,
    takerAssetId: BigNumber,
    makerAmountFilled: BigNumber,
    takerAmountFilled: BigNumber,
    fee: BigNumber,
    txHash: string,
    logIndex: number,
    blockNumber: number,
    receivedAt: Date,
    exchangeLabel: string,
  ): Promise<void> {
    try {
      // Determine BUY vs SELL and extract amounts
      // assetId == 0 means that side sent USDC (buying tokens)
      const makerSentUsdc = makerAssetId.isZero();

      const tokenAssetId = makerSentUsdc ? takerAssetId : makerAssetId;
      const tokenAssetIdStr = tokenAssetId.toString();

      let side: "BUY" | "SELL";
      let tokenAmount: BigNumber;
      let usdcAmount: BigNumber;

      if (role === "maker") {
        if (makerSentUsdc) {
          side = "BUY";
          usdcAmount = makerAmountFilled;
          tokenAmount = takerAmountFilled;
        } else {
          side = "SELL";
          tokenAmount = makerAmountFilled;
          usdcAmount = takerAmountFilled;
        }
      } else {
        // taker
        if (takerAssetId.isZero()) {
          side = "BUY";
          usdcAmount = takerAmountFilled;
          tokenAmount = makerAmountFilled;
        } else {
          side = "SELL";
          tokenAmount = takerAmountFilled;
          usdcAmount = makerAmountFilled;
        }
      }

      // Convert from 6-decimal on-chain representation
      const sizeNum = parseFloat(tokenAmount.toString()) / 1e6;
      const costNum = parseFloat(usdcAmount.toString()) / 1e6;

      if (sizeNum <= 0) return;

      const price = sizeNum > 0 ? costNum / sizeNum : 0;

      // Resolve token ID -> conditionId (market)
      const conditionId = await this.resolveTokenToMarket(tokenAssetIdStr);
      if (!conditionId) {
        console.warn(
          `[OnchainWatcher] Could not resolve token ${tokenAssetIdStr} to market, skipping`,
        );
        return;
      }

      // Get block timestamp for accurate executedAt
      let executedAt: Date;
      try {
        const block = await this.provider!.getBlock(blockNumber);
        executedAt = new Date(block.timestamp * 1000);
      } catch {
        executedAt = receivedAt;
      }

      const tradeId = `onchain:${txHash}:${logIndex}`;

      const trade: PolymarketTrade = {
        id: tradeId,
        taker: (address.proxyWallet || address.address).toLowerCase(),
        market: conditionId,
        asset_id: tokenAssetIdStr,
        side,
        price: price.toFixed(8),
        size: sizeNum.toFixed(8),
        fee_rate_bps: fee.gt(0) ? fee.toString() : undefined,
        timestamp: executedAt.toISOString(),
        transaction_hash: txHash,
      };

      this.eventsMatched++;
      const label = address.label || address.address.substring(0, 10);
      console.log(
        `[OnchainWatcher] ${exchangeLabel} ${side} ${sizeNum.toFixed(2)} @ $${price.toFixed(4)} for ${label} (block ${blockNumber}, tx ${txHash.substring(0, 10)}...)`,
      );

      const watcher = getWatcherService();
      await watcher.ingestTrade(trade, address, receivedAt);
    } catch (error) {
      console.error("[OnchainWatcher] Error processing event:", error);
    }
  }

  // ---------------------------------------------------------------------------
  // Token -> Market resolution
  // ---------------------------------------------------------------------------

  private async resolveTokenToMarket(
    tokenAssetId: string,
  ): Promise<string | null> {
    const cached = this.tokenToMarketCache.get(tokenAssetId);
    if (cached) return cached;

    try {
      const client = getPolymarketClient();
      const market = await client.getGammaMarketByTokenId(tokenAssetId);
      if (market) {
        this.tokenToMarketCache.set(tokenAssetId, market.conditionId);
        return market.conditionId;
      }
    } catch (error) {
      console.warn(
        `[OnchainWatcher] Token resolution failed for ${tokenAssetId}:`,
        error,
      );
    }
    return null;
  }

  // Backfill removed — bot runs 24/7 so real-time subscriptions are sufficient.
  // Backfill was burning through rate limiter tokens resolving token IDs for
  // events that had already been detected by polling.

  // ---------------------------------------------------------------------------
  // Watched address management
  // ---------------------------------------------------------------------------

  private async loadWatchedAddresses(): Promise<void> {
    const addresses = await db
      .select()
      .from(watchedAddresses)
      .where(
        and(
          eq(watchedAddresses.isActive, true),
          isNull(watchedAddresses.removedAt),
        ),
      );

    this.watchedProxies.clear();
    for (const addr of addresses) {
      const proxy = addr.proxyWallet?.toLowerCase();
      if (proxy) {
        this.watchedProxies.set(proxy, addr);
      }
    }
  }

  private async refreshWatchedAddresses(): Promise<void> {
    const oldKeys = new Set(this.watchedProxies.keys());

    await this.loadWatchedAddresses();

    const newKeys = new Set(this.watchedProxies.keys());
    const changed =
      oldKeys.size !== newKeys.size ||
      [...newKeys].some((k) => !oldKeys.has(k)) ||
      [...oldKeys].some((k) => !newKeys.has(k));

    if (changed && this.connected) {
      console.log(
        `[OnchainWatcher] Watched addresses changed (${oldKeys.size} -> ${newKeys.size}), resubscribing`,
      );
      for (const contract of this.contracts) {
        contract.removeAllListeners();
      }
      this.contracts = [];
      await this.subscribeToEvents();
    }
  }

  // ---------------------------------------------------------------------------
  // Utilities
  // ---------------------------------------------------------------------------

  private pruneProcessedEvents(): void {
    if (this.processedEvents.size > this.MAX_PROCESSED_EVENTS) {
      const entries = Array.from(this.processedEvents);
      this.processedEvents = new Set(
        entries.slice(entries.length - this.MAX_PROCESSED_EVENTS / 2),
      );
    }
  }
}

// Singleton
let instance: OnchainWatcherService | null = null;

export function getOnchainWatcherService(): OnchainWatcherService {
  if (!instance) {
    instance = new OnchainWatcherService();
  }
  return instance;
}
