import { db } from "../db/index.js";
import {
  watchedAddresses,
  observedTrades,
  executionIntents,
  systemState,
  positions,
  skippedTrades,
} from "../db/schema.js";
import { eq, and, isNull } from "drizzle-orm";
import { getPolymarketClient } from "./polymarket-client.js";
import { config } from "../config/index.js";
import {
  NormalizedTrade,
  generateIdempotencyKey,
  TradeSide,
  PolymarketTrade,
  toDecimal,
  calculatePercentScaledSize,
  SkipReason,
} from "../types/index.js";
import { Queue } from "bullmq";
import Decimal from "decimal.js";
import { classifyMarketType } from "../utils/marketClassification.js";
import { getTradeActivityTracker } from "./rate-limiter.js";

/**
 * Trade Watcher Service
 *
 * This is the READ-ONLY component that:
 * - Monitors Polymarket trades for watched addresses
 * - Normalizes trades into canonical format
 * - Deduplicates and persists observed trades
 * - Emits execution signals to the queue
 *
 * MUST NEVER place trades directly.
 */
export class WatcherService {
  private client = getPolymarketClient();
  private executionQueue: Queue;
  private isRunning = false;
  private startedAt: Date | null = null;
  private pollInterval: NodeJS.Timeout | null = null;
  private lastPollTime: Map<string, number> = new Map();
  private initialPositionsByAddress: Map<string, Set<string>> = new Map();
  private initialPositionsLoaded = false;
  private activeAddressCount = 0;
  private pollInProgress = false;
  private settingsCache: Map<string, unknown> = new Map();
  private settingsCacheExpiry = 0;
  private static readonly SETTINGS_CACHE_TTL_MS = 5000;

  constructor() {
    this.executionQueue = new Queue("execution", {
      connection: {
        url: config.redis.url,
      },
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 1000,
        },
        removeOnComplete: 100,
        removeOnFail: 1000,
      },
    });
  }

  /**
   * Get watcher status including uptime
   */
  getStatus(): {
    isRunning: boolean;
    startedAt: string | null;
    uptimeMs: number | null;
    activeAddresses: number;
  } {
    return {
      isRunning: this.isRunning,
      startedAt: this.startedAt?.toISOString() ?? null,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt.getTime() : null,
      activeAddresses: this.activeAddressCount,
    };
  }

  /**
   * Start the watcher service
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      console.log("[Watcher] Already running");
      return;
    }

    console.log("[Watcher] Starting watcher service...");

    // Reinitialize queue (in case it was closed by a reset)
    this.executionQueue = new Queue("execution", {
      connection: {
        url: config.redis.url,
      },
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: "exponential",
          delay: 1000,
        },
        removeOnComplete: 100,
        removeOnFail: 1000,
      },
    });
    console.log("[Watcher] Queue reinitialized");

    this.isRunning = true;
    this.startedAt = new Date();

    // Snapshot existing positions so we skip trades on them at startup.
    await this.loadInitialPositionsSnapshot();

    // Initial poll
    await this.pollAllAddresses();

    // Start polling interval
    this.pollInterval = setInterval(
      () => this.pollAllAddresses(),
      config.polling.intervalMs,
    );

    console.log(
      `[Watcher] Started, polling every ${config.polling.intervalMs}ms`,
    );
  }

  /**
   * Snapshot existing positions for each watched address at startup.
   * Trades on these positions are skipped until new positions appear.
   */
  private async loadInitialPositionsSnapshot(): Promise<void> {
    this.initialPositionsByAddress.clear();
    this.initialPositionsLoaded = false;

    const addresses = await db
      .select()
      .from(watchedAddresses)
      .where(
        and(
          eq(watchedAddresses.isActive, true),
          isNull(watchedAddresses.removedAt),
          // Only snapshot wallets we will actively poll
          eq(watchedAddresses.executionEnabled, true),
        ),
      );

    if (addresses.length === 0) {
      this.initialPositionsLoaded = true;
      return;
    }

    const concurrency = Math.max(1, config.polling.addressConcurrency || 1);
    await this.runWithConcurrency(addresses, concurrency, async (address) => {
      try {
        const positions = await this.client.getUserPositions(
          address.proxyWallet || address.address,
        );
        const openPositions = positions.filter(
          (p: any) => Number(p.size) > 0 && p.conditionId && p.asset,
        );
        const keys = new Set(
          openPositions.map((p: any) => `${p.conditionId}:${String(p.asset)}`),
        );
        if (keys.size > 0) {
          this.initialPositionsByAddress.set(address.id, keys);
        }
        console.log(
          `[Watcher] Seeded ${keys.size} existing positions for ${address.label || address.address}`,
        );
      } catch (error) {
        console.warn(
          `[Watcher] Failed to snapshot positions for ${address.address}:`,
          error,
        );
      }
    });

    this.initialPositionsLoaded = true;
    console.log(
      `[Watcher] Existing position snapshot loaded for ${addresses.length} addresses`,
    );
  }

  /**
   * Stop the watcher service
   */
  async stop(): Promise<void> {
    if (!this.isRunning) return;

    console.log("[Watcher] Stopping watcher service...");
    this.isRunning = false;

    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }

    await this.executionQueue.close();
    console.log("[Watcher] Stopped");
  }

  /**
   * Poll all active watched addresses
   */
  private async pollAllAddresses(): Promise<void> {
    // Skip if previous poll is still in progress (prevents rate limiter debt spiral)
    if (this.pollInProgress) return;
    this.pollInProgress = true;
    try {
      // Fetch all active addresses
      const addresses = await db
        .select()
        .from(watchedAddresses)
        .where(
          and(
            eq(watchedAddresses.isActive, true),
            isNull(watchedAddresses.removedAt),
            // Do not poll paused wallets
            eq(watchedAddresses.executionEnabled, true),
          ),
        );

      // Track count for status reporting
      this.activeAddressCount = addresses.length;

      if (addresses.length === 0) {
        return;
      }

      console.log(`[Watcher] Polling ${addresses.length} addresses...`);

      const concurrency = Math.max(1, config.polling.addressConcurrency || 1);
      const queue = addresses.filter((address) => {
        const lastPoll = this.lastPollTime.get(address.id);
        return !(
          lastPoll && Date.now() - lastPoll < config.polling.intervalMs / 2
        );
      });

      await this.runWithConcurrency(queue, concurrency, async (address) => {
        try {
          await this.pollAddress(address);
          this.lastPollTime.set(address.id, Date.now());
        } catch (error) {
          console.error(
            `[Watcher] Error polling address ${address.address}:`,
            error,
          );
        }
      });
    } catch (error) {
      console.error("[Watcher] Error in poll cycle:", error);
    } finally {
      this.pollInProgress = false;
    }
  }

  private async runWithConcurrency<T>(
    items: T[],
    limit: number,
    worker: (item: T) => Promise<void>,
  ): Promise<void> {
    if (items.length === 0) return;
    const queue = [...items];
    const runners = Array.from(
      { length: Math.min(limit, items.length) },
      async () => {
        while (queue.length) {
          const item = queue.shift();
          if (!item) return;
          await worker(item);
        }
      },
    );
    await Promise.all(runners);
  }

  /**
   * Poll a single address for new trades
   */
  private async pollAddress(
    address: typeof watchedAddresses.$inferSelect,
  ): Promise<void> {
    // Use stored proxy wallet if available (saves API call for discovery)
    const addressToQuery = address.proxyWallet || address.address;

    const trades = await this.client.getTradesByAddress(addressToQuery, {
      limit: config.polling.tradeLimit,
    });

    // If we discovered a proxy wallet and don't have one stored, save it
    const firstTrade = trades[0];
    if (!address.proxyWallet && firstTrade && firstTrade.taker) {
      const discoveredProxyWallet = firstTrade.taker.toLowerCase();
      if (discoveredProxyWallet.startsWith("0x")) {
        await db
          .update(watchedAddresses)
          .set({ proxyWallet: discoveredProxyWallet, updatedAt: new Date() })
          .where(eq(watchedAddresses.id, address.id));
        console.log(
          `[Watcher] Saved proxy wallet for ${address.address}: ${discoveredProxyWallet}`,
        );
      }
    }

    if (trades.length === 0) return;

    // Filter to new trades only
    const newTrades = this.filterNewTrades(trades, address.lastObservedTradeId);

    if (newTrades.length === 0) return;

    console.log(
      `[Watcher] Found ${newTrades.length} new trades for ${address.label || address.address}`,
    );

    // Process each new trade
    for (const trade of newTrades) {
      try {
        await this.ingestTrade(trade, address);
      } catch (error) {
        console.error(`[Watcher] Error processing trade ${trade.id}:`, error);
      }
    }

    // Update last observed trade ID
    const latestTradeId = newTrades[0]?.id;
    if (latestTradeId) {
      await db
        .update(watchedAddresses)
        .set({
          lastObservedTradeId: latestTradeId,
          lastObservedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(watchedAddresses.id, address.id));
    }
  }

  /**
   * Filter to only new trades (after lastObservedTradeId)
   */
  private filterNewTrades(
    trades: PolymarketTrade[],
    lastObservedTradeId: string | null,
  ): PolymarketTrade[] {
    if (!lastObservedTradeId) {
      // First time observing, only process the most recent trade
      // to avoid replaying history
      return trades.slice(0, 1);
    }

    const newTrades: PolymarketTrade[] = [];
    for (const trade of trades) {
      if (trade.id === lastObservedTradeId) {
        break;
      }
      newTrades.push(trade);
    }

    return newTrades;
  }

  /**
   * Process a single trade
   */
  async ingestTrade(
    trade: PolymarketTrade,
    address: typeof watchedAddresses.$inferSelect,
    streamReceivedAt?: Date,
  ): Promise<void> {
    // Normalize the trade
    const normalized = this.normalizeTrade(trade, address.address);

    // Skip invalid trades
    if (!normalized) {
      return;
    }

    // Generate idempotency key
    const idempotencyKey = generateIdempotencyKey({
      sourceAddress: normalized.sourceAddress,
      marketId: normalized.marketId,
      outcomeId: normalized.outcomeId,
      side: normalized.side,
      sourceTradeId: normalized.sourceTradeId,
    });

    // Check if already observed (idempotency)
    const existing = await db
      .select()
      .from(observedTrades)
      .where(eq(observedTrades.idempotencyKey, idempotencyKey))
      .limit(1);

    if (existing.length > 0) {
      console.log(`[Watcher] Trade ${trade.id} already observed, skipping`);
      return;
    }

    // Early exit for observe-only wallets — no API calls, no DB writes
    if (!address.executionEnabled) {
      return;
    }

    // Use embedded trade data first (from API response), fall back to market API
    let marketSlug = (trade as any)._slug || null;
    let marketQuestion = (trade as any)._title || null;
    let outcomeName: string | null = null;

    // Try cached Gamma data first (free, no API call). Only fetch from API on cache miss
    // when we're missing slug/question. The outcome name from Gamma is authoritative
    // (the activity API's _outcome field is unreliable — same token_id gets labeled
    // both "Up" and "Down" at different times).
    let market = this.client.getCachedGammaMarket(normalized.marketId);
    if (!market && (!marketSlug || !marketQuestion)) {
      market = await this.client.getGammaMarket(normalized.marketId);
    }
    if (market) {
      marketSlug = marketSlug || market.slug;
      marketQuestion = marketQuestion || market.question;
      outcomeName =
        this.getOutcomeName(market, normalized.outcomeId) || null;
    }

    // Fall back to activity API _outcome only if Gamma didn't resolve it
    if (!outcomeName) {
      outcomeName = (trade as any)._outcome || null;
    }

    // RULE: Skip any markets with "Biden" in the name (stale/problematic data)
    // Also skip if we couldn't get market name - safer to skip unknown markets
    if (!marketQuestion) {
      console.log(
        `[Watcher] Skipping trade - no market data available for ${normalized.marketId}`,
      );
      return;
    }

    if (marketQuestion.toLowerCase().includes("biden")) {
      console.log(
        `[Watcher] Skipping trade - blocked market: "${marketQuestion}"`,
      );
      return;
    }

    // Persist observed trade (onConflictDoNothing handles race between on-chain and polling detection)
    const inserted = await db
      .insert(observedTrades)
      .values({
        watchedAddressId: address.id,
        sourceTradeId: normalized.sourceTradeId,
        marketId: normalized.marketId,
        marketSlug,
        marketQuestion,
        outcomeId: normalized.outcomeId,
        outcomeName,
        side: normalized.side,
        price: normalized.price,
        size: normalized.size,
        totalValue: normalized.totalValue,
        executedAt: normalized.executedAt,
        rawData: normalized.rawData,
        streamReceivedAt,
        idempotencyKey,
      })
      .onConflictDoNothing()
      .returning();

    const observedTrade = inserted[0];
    if (!observedTrade) {
      // Lost the race — another detection path already inserted this trade
      return;
    }

    console.log(
      `[Watcher] Observed trade: ${normalized.side} ${normalized.size} @ ${normalized.price}`,
    );

    // Track this observation for real-time stats
    getTradeActivityTracker().trackObserved();

    // Always run intent creation logic so watcher-side filters are recorded as skipped trades
    await this.createExecutionIntent(observedTrade, address);
  }

  /**
   * Record a watcher-side skip for an observed trade (idempotent).
   * This is used for cases where we observe a trade but decide not to enqueue an execution intent.
   */
  private async recordWatcherSkip(params: {
    observed: typeof observedTrades.$inferSelect;
    address: typeof watchedAddresses.$inferSelect;
    reason: SkipReason;
    details?: unknown;
    currentPrice?: string | null;
  }): Promise<void> {
    const { observed, address, reason, details, currentPrice } = params;

    // Idempotency: if we already recorded a skip for this observed trade, don't duplicate.
    const existing = await db
      .select({ id: skippedTrades.id })
      .from(skippedTrades)
      .where(eq(skippedTrades.observedTradeId, observed.id))
      .limit(1);

    if (existing.length > 0) return;

    await db.insert(skippedTrades).values({
      observedTradeId: observed.id,
      watchedAddressId: address.id,
      reason,
      details: details ?? null,
      sourcePrice: observed.price,
      currentPrice: currentPrice ?? null,
      priceDeviation: null,
      thresholdAtTime: null,
      createdAt: new Date(),
    });

    // Track skip for real-time stats
    getTradeActivityTracker().trackSkipped();
  }

  /**
   * Normalize a Polymarket trade to our canonical format
   */
  private normalizeTrade(
    trade: PolymarketTrade,
    sourceAddress: string,
  ): NormalizedTrade | null {
    try {
      // Validate required fields
      if (!trade.market || trade.market === "unknown") {
        console.log(`[Watcher] Skipping trade with no market ID: ${trade.id}`);
        return null;
      }
      if (!trade.asset_id || trade.asset_id === "unknown") {
        console.log(`[Watcher] Skipping trade with no asset ID: ${trade.id}`);
        return null;
      }

      const price = toDecimal(trade.price || "0");
      const size = toDecimal(trade.size || "0");

      if (size.isZero()) {
        console.log(`[Watcher] Skipping trade with zero size: ${trade.id}`);
        return null;
      }

      const totalValue = price.times(size);

      // Parse timestamp safely
      let executedAt: Date;
      try {
        executedAt = new Date(trade.timestamp);
        if (isNaN(executedAt.getTime())) {
          executedAt = new Date();
        }
      } catch {
        executedAt = new Date();
      }

      // Determine trade side - check for REDEEM type first
      let side: TradeSide = (trade.side || "BUY") as TradeSide;
      const tradeAny = trade as any;
      if (tradeAny.type === "REDEEM" || tradeAny.type === "redeem") {
        side = "REDEEM";
      }

      return {
        // Use transaction_hash for dedup when available — it's the same
        // regardless of whether the trade was detected on-chain or via polling.
        sourceTradeId: trade.transaction_hash || trade.id,
        sourceAddress: sourceAddress.toLowerCase(),
        marketId: trade.market,
        outcomeId: trade.asset_id,
        side,
        price: price.toFixed(8),
        size: size.toFixed(8),
        totalValue: totalValue.toFixed(8),
        executedAt,
        rawData: trade,
      };
    } catch (error) {
      console.error(`[Watcher] Error normalizing trade ${trade.id}:`, error);
      return null;
    }
  }

  /**
   * Get outcome name from market metadata by matching outcomeId to clobTokenIds
   */
  private getOutcomeName(
    market: { outcomes?: string | string[]; clobTokenIds?: string | string[] } | null,
    outcomeId: string,
  ): string | undefined {
    if (!market?.outcomes) return undefined;
    const outcomes: string[] =
      typeof market.outcomes === "string"
        ? JSON.parse(market.outcomes)
        : market.outcomes;

    // Match outcomeId against the market's clobTokenIds to find the correct index
    if (market.clobTokenIds) {
      const tokenIds: string[] =
        typeof market.clobTokenIds === "string"
          ? JSON.parse(market.clobTokenIds)
          : market.clobTokenIds;
      const idx = tokenIds.indexOf(outcomeId);
      if (idx >= 0 && idx < outcomes.length) {
        return outcomes[idx];
      }
    }

    // Fallback: if we can't match, return undefined rather than guessing
    return undefined;
  }

  /**
   * Get trading base (actual wallet balance)
   * This is the value used for percentage-based trade sizing.
   * We use the real USDC.e balance, not a calculated value that subtracts P/L.
   * This ensures you can always trade with your available funds regardless of past losses.
   */

  /**
   * Create an execution intent for the observed trade
   */
  private async createExecutionIntent(
    observed: typeof observedTrades.$inferSelect,
    address: typeof watchedAddresses.$inferSelect,
  ): Promise<void> {
    // Check global kill switch
    const killSwitch = await this.getSystemState("kill_switch_active");
    if (killSwitch === true && observed.side === "BUY") {
      console.log(
        "[Watcher] Kill switch active, not creating BUY execution intent",
      );
      await this.recordWatcherSkip({
        observed,
        address,
        reason: "KILL_SWITCH_ACTIVE",
        details: { source: "watcher", side: observed.side },
      });
      return;
    }

    // Check if trade was detected too late (BUY only - SELL/REDEEM should always execute)
    if (observed.side === "BUY" && observed.executedAt) {
      const buyMaxAgeSeconds =
        Number(await this.getSystemState("buy_max_age_seconds")) || 60;
      const tradeAgeMs = Date.now() - new Date(observed.executedAt).getTime();
      const tradeAgeSec = tradeAgeMs / 1000;

      if (tradeAgeSec > buyMaxAgeSeconds) {
        // Fetch current price to show in the UI
        let currentPrice: string | null = null;
        try {
          const price = await this.client.getPrice(
            observed.outcomeId,
            observed.side.toLowerCase() as "buy" | "sell",
          );
          if (price) currentPrice = price;
        } catch {
          // Ignore price fetch errors for skip logging
        }

        console.log(
          `[Watcher] Trade detected too late (${tradeAgeSec.toFixed(1)}s > ${buyMaxAgeSeconds}s limit), skipping BUY`,
        );
        await this.recordWatcherSkip({
          observed,
          address,
          reason: "OBSERVED_TOO_LATE",
          details: {
            source: "watcher",
            tradeAgeSeconds: Number(tradeAgeSec.toFixed(1)),
            maxAgeSeconds: buyMaxAgeSeconds,
            whaleTradeTime: observed.executedAt.toISOString(),
            detectedAt: new Date().toISOString(),
            priceAtDetection: currentPrice,
          },
          currentPrice,
        });
        return;
      }
    }

    // Per-address pause toggle (UI: Pause/Resume). If disabled, don't even enqueue intents.
    if (!address.executionEnabled) {
      console.log(
        `[Watcher] Address execution disabled (${address.address}), skipping intent`,
      );
      await this.recordWatcherSkip({
        observed,
        address,
        reason: "EXECUTION_DISABLED",
        details: { source: "watcher", executionEnabled: false },
      });
      return;
    }

    if (this.initialPositionsLoaded) {
      const key = `${observed.marketId}:${observed.outcomeId}`;
      const existing = this.initialPositionsByAddress.get(address.id);
      if (existing?.has(key)) {
        const localPosition = await db
          .select({ id: positions.id })
          .from(positions)
          .where(
            and(
              eq(positions.watchedAddressId, address.id),
              eq(positions.marketId, observed.marketId),
              eq(positions.outcomeId, observed.outcomeId),
              eq(positions.isOpen, true),
            ),
          )
          .limit(1);

        if (localPosition.length === 0) {
          console.log(
            `[Watcher] Skipping trade on existing position at startup (${observed.marketId}:${observed.outcomeId})`,
          );
          await this.recordWatcherSkip({
            observed,
            address,
            reason: "EXISTING_POSITION_AT_START",
            details: {
              source: "watcher",
              marketId: observed.marketId,
              outcomeId: observed.outcomeId,
              side: observed.side,
            },
          });
          return;
        } else {
          console.log(
            `[Watcher] Existing position at startup, but local position is open - allowing trade (${observed.marketId}:${observed.outcomeId})`,
          );
        }
      }
    }

    // Calculate scaled size based on trade type
    let scaledSize: string;

    if (observed.side === "BUY") {
      // --------------------------------------------------------------------
      // Policy knobs (runtime-adjustable)
      // --------------------------------------------------------------------
      const buyEnabled = (await this.getSystemState("buy_enabled")) !== false;
      if (!buyEnabled) {
        console.log("[Watcher] BUY disabled by policy, skipping intent");
        await this.recordWatcherSkip({
          observed,
          address,
          reason: "BUY_DISABLED",
          details: { source: "watcher", buyEnabled: false },
        });
        return;
      }

      // Market type allowlist (best-effort heuristic)
      const marketType = classifyMarketType({
        marketQuestion: observed.marketQuestion,
        marketSlug: observed.marketSlug,
      });
      const allowSports =
        (await this.getSystemState("allow_market_sports")) !== false;
      const allowCrypto =
        (await this.getSystemState("allow_market_crypto")) !== false;
      const allowPolitics =
        (await this.getSystemState("allow_market_politics")) !== false;
      const allowOther =
        (await this.getSystemState("allow_market_other")) !== false;
      const allowed =
        (marketType === "sports" && allowSports) ||
        (marketType === "crypto" && allowCrypto) ||
        (marketType === "politics" && allowPolitics) ||
        (marketType === "other" && allowOther);
      if (!allowed) {
        console.log(
          `[Watcher] BUY blocked by market type policy (${marketType}), skipping intent`,
        );
        await this.recordWatcherSkip({
          observed,
          address,
          reason: "POLICY_FILTERED",
          details: {
            source: "watcher",
            rule: "marketType",
            marketType,
            allowSports,
            allowCrypto,
            allowPolitics,
            allowOther,
          },
        });
        return;
      }

      // Expiry filter (skip buys too close to end)
      const minExpiryMinutes =
        Number(await this.getSystemState("buy_min_expiry_minutes")) || 0;
      if (minExpiryMinutes > 0) {
        const gm = await this.client.getGammaMarket(observed.marketId);
        const endDateStr = gm?.endDate;
        if (endDateStr) {
          const endMs = new Date(endDateStr).getTime();
          const minsToExpiry = (endMs - Date.now()) / (1000 * 60);
          if (
            Number.isFinite(minsToExpiry) &&
            minsToExpiry < minExpiryMinutes
          ) {
            console.log(
              `[Watcher] BUY blocked: market expires in ${minsToExpiry.toFixed(1)}m (< ${minExpiryMinutes}m)`,
            );
            await this.recordWatcherSkip({
              observed,
              address,
              reason: "POLICY_FILTERED",
              details: {
                source: "watcher",
                rule: "minExpiryMinutes",
                minExpiryMinutes,
                minsToExpiry: Number(minsToExpiry.toFixed(3)),
                endDateStr,
              },
            });
            return;
          }
        }
      }

      // Minimum balance check for new markets
      const minBalanceNewMarket =
        Number(await this.getSystemState("min_balance_new_market")) || 100;
      if (minBalanceNewMarket > 0) {
        // Get current wallet balance (dry run vs live)
        const isDryRun = (await this.getSystemState("dry_run_mode")) === true;
        const { getSystemService } = await import("./system.js");
        const systemService = getSystemService();
        const currentBalance = isDryRun
          ? await systemService.getSimulatedWalletBalance()
          : await systemService.getOnChainUsdcBalance();

        if (currentBalance < minBalanceNewMarket) {
          // Check if this is a "new market" — no existing open position
          const existingPosition = await db
            .select({ id: positions.id })
            .from(positions)
            .where(
              and(
                eq(positions.watchedAddressId, address.id),
                eq(positions.marketId, observed.marketId),
                eq(positions.isOpen, true),
              ),
            )
            .limit(1);

          if (existingPosition.length === 0) {
            console.log(
              `[Watcher] Balance $${currentBalance.toFixed(2)} < min $${minBalanceNewMarket} for new market, skipping BUY`,
            );
            await this.recordWatcherSkip({
              observed,
              address,
              reason: "BELOW_MIN_BALANCE_NEW_MARKET",
              details: {
                source: "watcher",
                currentBalance: Number(currentBalance.toFixed(2)),
                minBalanceNewMarket,
                marketId: observed.marketId,
                isDryRun,
              },
            });
            return;
          }
          // Has existing position — allow adding to it even with low balance
        }
      }

      const buySizingMode = String(
        (await this.getSystemState("buy_sizing_mode")) || "TARGET_SPEND",
      );

      if (buySizingMode === "MIRROR_WHALE_USD_PERCENT") {
        const globalPct =
          Number(await this.getSystemState("mirror_whale_usd_percent")) || 10;
        const addrOverrideRaw = (address as any)
          .mirrorWhaleUsdPercentOverride as string | null | undefined;
        const addrOverride =
          addrOverrideRaw == null ? null : Number(addrOverrideRaw);
        const pct = Number.isFinite(addrOverride)
          ? (addrOverride as number)
          : globalPct;
        const p = Math.max(0, pct);
        if (p <= 0) {
          await this.recordWatcherSkip({
            observed,
            address,
            reason: "POLICY_FILTERED",
            details: {
              source: "watcher",
              rule: "mirrorWhaleUsdPercent",
              note: "pct<=0 disables MIRROR_WHALE_USD_PERCENT for this wallet",
              pct,
              globalPct,
              addrOverride,
            },
          });
          return;
        }
        const whaleUsd = toDecimal(observed.price).times(
          toDecimal(observed.size),
        );
        const targetUsd = whaleUsd.times(toDecimal(p)).div(100);
        // Compute shares at the observed price (best-effort USD matching)
        const desiredShares = targetUsd.div(toDecimal(observed.price));
        // Avoid zero-share orders
        scaledSize = Decimal.max(
          desiredShares,
          toDecimal("0.00000001"),
        ).toFixed(8);
        console.log(
          `[Watcher] BUY mirror USD%: whaleUsd=$${whaleUsd.toFixed(4)} pct=${p}% (source=${addrOverride != null ? "wallet" : "global"}) targetUsd=$${targetUsd.toFixed(4)} -> size=${scaledSize}`,
        );
      } else if (buySizingMode === "MIRROR_WHALE_SIZE") {
        // Mirror the whale's observed size, optionally scaled by address.percentScale.
        // WARNING: this can be very large if the whale spends a lot. Risk caps still apply downstream.
        const scale = parseFloat(address.percentScale || "100");
        scaledSize = calculatePercentScaledSize(observed.size, scale);
        console.log(
          `[Watcher] BUY mirror size: whale=${observed.size} scaled=${scaledSize} (scale=${scale}%)`,
        );
      } else {
        // Default: Buy as close to $X as possible (size is fractional-capable on Polymarket CLOB).
        // We compute shares as (target USD / price) and round down to avoid overspending.
        const TARGET_SPEND =
          Number(await this.getSystemState("buy_target_spend_usd")) || 2.0;
        const tokenPrice = toDecimal(observed.price);
        if (tokenPrice.lte(0)) {
          await this.recordWatcherSkip({
            observed,
            address,
            reason: "API_ERROR",
            details: {
              source: "watcher",
              rule: "targetSpend",
              error: "invalid_price",
              price: observed.price,
            },
          });
          return;
        }

        const desiredShares = toDecimal(String(TARGET_SPEND)).div(tokenPrice);
        scaledSize = Decimal.max(
          desiredShares,
          toDecimal("0.00000001"),
        ).toFixed(8);
        const estimatedCost = tokenPrice.times(toDecimal(scaledSize));
        console.log(
          `[Watcher] BUY target $${TARGET_SPEND}: size=${scaledSize} @ $${tokenPrice.toFixed(4)} ≈ $${estimatedCost.toFixed(4)}`,
        );
      }
    } else {
      // SELL/REDEEM: Sell proportionally based on what % of their position they sold
      const ourPosition = await db
        .select()
        .from(positions)
        .where(
          and(
            eq(positions.watchedAddressId, address.id),
            eq(positions.marketId, observed.marketId),
            eq(positions.outcomeId, observed.outcomeId),
            eq(positions.isOpen, true),
          ),
        )
        .limit(1);

      const ourPos = ourPosition[0];
      if (ourPos && toDecimal(ourPos.size).greaterThan(0)) {
        const ourSize = toDecimal(ourPos.size);
        const theirSellSize = toDecimal(observed.size);
        const avgEntry = toDecimal(ourPos.averageEntryPrice);
        const sellPrice = toDecimal(observed.price);
        const sellSizingMode = String(
          (await this.getSystemState("sell_sizing_mode")) || "PROPORTIONAL",
        );

        // Mirror mode: attempt to sell the same size as the whale (optionally scaled), capped to our position.
        if (sellSizingMode === "MIRROR_WHALE_USD_PERCENT") {
          const globalPct =
            Number(await this.getSystemState("mirror_whale_usd_percent")) || 10;
          const addrOverrideRaw = (address as any)
            .mirrorWhaleUsdPercentOverride as string | null | undefined;
          const addrOverride =
            addrOverrideRaw == null ? null : Number(addrOverrideRaw);
          const pct = Number.isFinite(addrOverride)
            ? (addrOverride as number)
            : globalPct;
          const p = Math.max(0, pct);
          if (p <= 0) {
            await this.recordWatcherSkip({
              observed,
              address,
              reason: "POLICY_FILTERED",
              details: {
                source: "watcher",
                rule: "mirrorWhaleUsdPercent",
                note: "pct<=0 disables MIRROR_WHALE_USD_PERCENT for this wallet",
                pct,
                globalPct,
                addrOverride,
              },
            });
            return;
          }
          const whaleUsd = sellPrice.times(theirSellSize);
          const targetUsd = whaleUsd.times(toDecimal(p)).div(100);
          const desired = targetUsd.div(sellPrice);
          let sellAmount = Decimal.min(desired, ourSize);

          // Min sell shares clamp (avoid tiny dust sells)
          const minSellShares =
            Number(await this.getSystemState("min_sell_shares")) || 0;
          if (minSellShares > 0 && sellAmount.lessThan(minSellShares)) {
            sellAmount = Decimal.min(ourSize, toDecimal(minSellShares));
          }

          scaledSize = sellAmount.toFixed(8);
          console.log(
            `[Watcher] SELL mirror USD%: whaleUsd=$${whaleUsd.toFixed(4)} pct=${p}% (source=${addrOverride != null ? "wallet" : "global"}) targetUsd=$${targetUsd.toFixed(4)} -> selling=${scaledSize} (cap=${ourSize.toFixed(8)})`,
          );
        } else if (sellSizingMode === "MIRROR_WHALE_SIZE") {
          const scale = parseFloat(address.percentScale || "100");
          const desired = toDecimal(
            calculatePercentScaledSize(observed.size, scale),
          );
          const sellAmount = Decimal.min(desired, ourSize);
          scaledSize = sellAmount.toFixed(8);
          console.log(
            `[Watcher] SELL mirror size: whale=${observed.size} scaled=${desired.toFixed(8)} -> selling=${scaledSize} (cap=${ourSize.toFixed(8)})`,
          );
        } else {
          // Try to get their current position to calculate sell percentage
          // Their position AFTER sell = current position
          // Their position BEFORE sell = current position + sell size
          try {
            const theirPositions = await this.client.getUserPositions(
              address.proxyWallet || address.address,
            );
            const theirPosition = theirPositions.find(
              (p: any) =>
                p.conditionId === observed.marketId &&
                String(p.asset) === observed.outcomeId,
            );

            if (theirPosition && parseFloat(theirPosition.size) > 0) {
              // They still have a position - calculate what % they sold
              const theirRemainingSize = toDecimal(theirPosition.size);
              const theirOriginalSize = theirRemainingSize.plus(theirSellSize);
              const sellPercent = theirSellSize.dividedBy(theirOriginalSize);
              let effectiveSellPercent = sellPercent;

              // Optional profit-taking: if we're significantly in profit at the sell price,
              // ensure we sell at least X% even if the whale only trims a little.
              const takeProfitEnabled =
                (await this.getSystemState("take_profit_enabled")) === true;
              const tpThresh =
                Number(
                  await this.getSystemState("take_profit_threshold_pct"),
                ) || 20;
              const tpMinPct =
                Number(
                  await this.getSystemState("take_profit_min_sell_percent"),
                ) || 50;
              if (takeProfitEnabled && avgEntry.greaterThan(0)) {
                const pnlPct = sellPrice
                  .minus(avgEntry)
                  .div(avgEntry)
                  .times(100);
                if (pnlPct.greaterThanOrEqualTo(tpThresh)) {
                  const minPctDecimal = toDecimal(tpMinPct).div(100);
                  if (minPctDecimal.greaterThan(effectiveSellPercent)) {
                    effectiveSellPercent = minPctDecimal;
                  }
                }
              }

              // Sell the (possibly adjusted) percentage of our position
              let ourSellSize = ourSize.times(effectiveSellPercent);

              // Min sell shares clamp (avoid tiny dust sells)
              const minSellShares =
                Number(await this.getSystemState("min_sell_shares")) || 0;
              if (minSellShares > 0 && ourSellSize.lessThan(minSellShares)) {
                ourSellSize = Decimal.min(ourSize, toDecimal(minSellShares));
              }

              scaledSize = ourSellSize.toFixed(8);

              console.log(
                `[Watcher] ${observed.side}: Whale sold ${sellPercent.times(100).toFixed(1)}% of position (${observed.size} of ${theirOriginalSize.toFixed(2)})`,
              );
              if (!effectiveSellPercent.equals(sellPercent)) {
                console.log(
                  `[Watcher] ${observed.side}: Profit-taking adjusted sell to ${effectiveSellPercent.times(100).toFixed(1)}%`,
                );
              }
              console.log(
                `[Watcher] ${observed.side}: We're selling ${scaledSize} of our ${ourSize.toFixed(2)} shares`,
              );
            } else {
              // They sold their entire position - we sell ours too
              scaledSize = ourPos.size;
              console.log(
                `[Watcher] ${observed.side}: Whale exited completely - selling ALL our ${scaledSize} shares`,
              );
            }
          } catch (error) {
            // Can't get their position - fall back to selling same token amount (capped at our position)
            const sellAmount = Decimal.min(theirSellSize, ourSize);
            scaledSize = sellAmount.toFixed(8);
            console.log(
              `[Watcher] ${observed.side}: Could not fetch whale position, selling ${scaledSize} shares (matching their trade, capped at our position)`,
            );
          }
        }
      } else {
        // We don't have a position in this market - skip
        console.log(
          `[Watcher] ${observed.side}: No position to sell in market ${observed.marketId}, skipping`,
        );
        await this.recordWatcherSkip({
          observed,
          address,
          reason: "NO_POSITION_TO_SELL",
          details: {
            source: "watcher",
            marketId: observed.marketId,
            outcomeId: observed.outcomeId,
            side: observed.side,
          },
        });
        return;
      }
    }

    // Skip BUY trades below $1 minimum - not worth the fees/slippage
    if (observed.side === "BUY") {
      const MIN_TRADE_VALUE_USD =
        Number(await this.getSystemState("min_trade_value_usd")) || 1.0;
      const tradePrice = toDecimal(observed.price);
      const tradeSize = toDecimal(scaledSize);
      const estimatedTradeValue = tradePrice.times(tradeSize);

      if (
        estimatedTradeValue.lessThan(MIN_TRADE_VALUE_USD) &&
        tradePrice.greaterThan(0)
      ) {
        const adjustBelowMinimum =
          (await this.getSystemState("adjust_below_minimum")) === true;

        if (adjustBelowMinimum) {
          // Adjust size up so the trade value is $1.15 (safely above Polymarket's ~$1 minimum)
          const ADJUSTED_TARGET = toDecimal("1.15");
          const adjustedSize = ADJUSTED_TARGET.div(tradePrice);
          const originalSize = scaledSize;
          scaledSize = adjustedSize.toFixed(8);
          console.log(
            `[Watcher] BUY below minimum ($${estimatedTradeValue.toFixed(2)}), adjusted size up: ${originalSize} -> ${scaledSize} (~$${ADJUSTED_TARGET.toFixed(2)})`,
          );
        } else {
          console.log(
            `[Watcher] Skipping BUY: trade value $${estimatedTradeValue.toFixed(2)} below minimum $${MIN_TRADE_VALUE_USD}`,
          );

          // Record as skipped trade
          await db.insert(skippedTrades).values({
            observedTradeId: observed.id,
            watchedAddressId: address.id,
            reason: "BELOW_MIN_TRADE_VALUE",
            details: {
              estimatedValue: estimatedTradeValue.toFixed(2),
              minimumValue: MIN_TRADE_VALUE_USD,
              scaledSize,
              price: observed.price,
            },
            sourcePrice: observed.price,
          });

          getTradeActivityTracker().trackSkipped();
          return;
        }
      }
    }

    // Create intent idempotency key
    const intentIdempotencyKey = `intent:${observed.idempotencyKey}`;

    // Check if intent already exists
    const existingIntent = await db
      .select()
      .from(executionIntents)
      .where(eq(executionIntents.idempotencyKey, intentIdempotencyKey))
      .limit(1);

    if (existingIntent.length > 0) {
      console.log(
        `[Watcher] Execution intent already exists for trade ${observed.id}`,
      );
      return;
    }

    // Create execution intent
    const [intent] = await db
      .insert(executionIntents)
      .values({
        observedTradeId: observed.id,
        watchedAddressId: address.id,
        idempotencyKey: intentIdempotencyKey,
        status: "pending",
        marketId: observed.marketId,
        outcomeId: observed.outcomeId,
        side: observed.side,
        sourcePrice: observed.price,
        sourceSize: observed.size,
        scaledSize,
        percentScaleApplied: address.percentScale,
      })
      .returning();

    console.log(
      `[Watcher] Created execution intent: ${intent!.id} (${observed.side} ${scaledSize})`,
    );

    // Queue for execution with priority
    // SELL/REDEEM get priority 1 (highest), BUY gets priority 10
    const isSellOrRedeem =
      observed.side === "SELL" || observed.side === "REDEEM";
    const priority = isSellOrRedeem ? 1 : 10;

    await this.executionQueue.add(
      "execute-trade",
      {
        executionIntentId: intent!.id,
        observedTradeId: observed.id,
        watchedAddressId: address.id,
        marketId: observed.marketId,
        outcomeId: observed.outcomeId,
        side: observed.side as TradeSide,
        scaledSize,
        sourcePrice: observed.price,
        // Include market metadata for position creation (fallback if API fails)
        marketSlug: observed.marketSlug || undefined,
        marketQuestion: observed.marketQuestion || undefined,
        outcomeName: observed.outcomeName || undefined,
      },
      {
        jobId: intent!.id, // Use intent ID as job ID for deduplication
        priority, // Lower number = higher priority (SELL/REDEEM=1, BUY=10)
        // All trades get retries, but SELL/REDEEM get more attempts and faster retry
        attempts: isSellOrRedeem ? 10 : 5,
        backoff: isSellOrRedeem
          ? { type: "fixed", delay: 2000 } // SELL/REDEEM: retry every 2 seconds
          : { type: "exponential", delay: 3000 }, // BUY: exponential backoff starting at 3s
      },
    );

    // Mark as queued only after successfully enqueueing the BullMQ job
    await db
      .update(executionIntents)
      .set({ status: "queued", updatedAt: new Date() })
      .where(eq(executionIntents.id, intent!.id));
  }

  /**
   * Refresh the in-memory settings cache with a single bulk query.
   */
  private async refreshSettingsCache(): Promise<void> {
    const rows = await db.select().from(systemState);
    this.settingsCache.clear();
    for (const row of rows) {
      this.settingsCache.set(row.key, row.value);
    }
    this.settingsCacheExpiry = Date.now() + WatcherService.SETTINGS_CACHE_TTL_MS;
  }

  /**
   * Get system state value (cached, 5s TTL — turns 22 DB queries into 0-1 per cycle)
   */
  private async getSystemState(key: string): Promise<unknown> {
    if (Date.now() >= this.settingsCacheExpiry) {
      await this.refreshSettingsCache();
    }
    return this.settingsCache.get(key);
  }
}

// Singleton instance
let watcherInstance: WatcherService | null = null;

export function getWatcherService(): WatcherService {
  if (!watcherInstance) {
    watcherInstance = new WatcherService();
  }
  return watcherInstance;
}
