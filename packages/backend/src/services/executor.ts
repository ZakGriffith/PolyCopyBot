import { Worker, Job, Queue } from "bullmq";
import { db } from "../db/index.js";
import {
  executionIntents,
  executedTrades,
  skippedTrades,
  positions,
  watchedAddresses,
  systemErrors,
  observedTrades,
} from "../db/schema.js";
import { eq, and, sql, inArray } from "drizzle-orm";
import { getPolymarketClient } from "./polymarket-client.js";
import { config } from "../config/index.js";
import { getSystemService } from "./system.js";
import {
  ExecuteTradeJob,
  TradeSide,
  SkipReason,
  calculatePriceDeviation,
  toDecimal,
} from "../types/index.js";
import Decimal from "decimal.js";
import { getTradeActivityTracker } from "./rate-limiter.js";
//Fake comment so I can save and format
/**
 * Execution Engine
 *
 * Receives trade signals from the watcher and executes them.
 * Implements all safety controls and validation.
 *
 * ONLY this component is allowed to place trades.
 */
export class ExecutorService {
  private client = getPolymarketClient();
  private system = getSystemService();
  private worker: Worker | null = null;
  private queue: Queue | null = null;
  private isRunning = false;
  private tradesThisMinute = 0;
  private lastMinuteReset = Date.now();
  private staleOrderCheckInterval: NodeJS.Timeout | null = null;
  private staleBuyCullerInterval: NodeJS.Timeout | null = null;
  private recoveryInterval: NodeJS.Timeout | null = null;

  // Stale order timeout - cancel LIVE orders older than this (30 seconds)
  private readonly STALE_ORDER_TIMEOUT_MS = 30 * 1000;

  /**
   * Start the executor service
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      console.log("[Executor] Already running");
      return;
    }

    console.log("[Executor] Starting executor service...");
    this.isRunning = true;

    // Initialize the queue for re-queuing pending jobs
    this.queue = new Queue("execution", {
      connection: { url: config.redis.url },
    });

    this.worker = new Worker(
      "execution",
      async (job: Job<ExecuteTradeJob>) => {
        return this.processJob(job);
      },
      {
        connection: {
          url: config.redis.url,
        },
        concurrency: config.safety.executorConcurrency ?? 1,
        limiter: {
          max: config.safety.maxTradesPerMinute,
          duration: 60000,
        },
      },
    );

    this.worker.on("completed", (job) => {
      console.log(`[Executor] Job ${job.id} completed`);
    });

    this.worker.on("failed", (job, error) => {
      console.error(`[Executor] Job ${job?.id} failed:`, error);
    });

    console.log("[Executor] Started");

    // Recover any pending execution intents that were lost during restart
    await this.recoverPendingIntents();

    // Start stale order cleanup (check every 30 seconds)
    this.staleOrderCheckInterval = setInterval(() => {
      this.cancelStaleOrders().catch((err) =>
        console.error("[Executor] Error in stale order cleanup:", err),
      );
    }, 30 * 1000);

    // Periodic recovery so a transient crash or queue hiccup doesn't leave us with multi-minute backlog.
    // This is intentionally conservative (once per minute) to avoid thrashing.
    this.recoveryInterval = setInterval(() => {
      this.recoverPendingIntents().catch((err) =>
        console.error("[Executor] Error in periodic intent recovery:", err),
      );
    }, 60 * 1000);

    // Cull stale BUY intents that are sitting in the queue (check every 15 seconds).
    // This prevents the executor from being clogged by BUYs that are guaranteed to be skipped as TRADE_TOO_OLD.
    this.staleBuyCullerInterval = setInterval(() => {
      this.cullStaleBuyIntents().catch((err) =>
        console.error("[Executor] Error culling stale BUY intents:", err),
      );
    }, 15 * 1000);

    // Run initial check after 10 seconds
    setTimeout(() => this.cancelStaleOrders().catch(() => {}), 10 * 1000);
    setTimeout(() => this.recoverPendingIntents().catch(() => {}), 10 * 1000);
    setTimeout(() => this.cullStaleBuyIntents().catch(() => {}), 10 * 1000);
  }

  /**
   * Recover pending execution intents that were not processed
   * This handles the case where the server crashed and jobs were lost from Redis
     */
  private async recoverPendingIntents(): Promise<number> {
    try {
      // We should NEVER re-queue stale BUY intents on restart.
      // If the BUY signal is older than buyMaxAgeSeconds, mark it skipped immediately so it
      // doesn't clog the queue and cause a TRADE_TOO_OLD storm.
      const settingsForAge = await this.system.getSettings();
      const MAX_TRADE_AGE_MS = (settingsForAge.buyMaxAgeSeconds || 60) * 1000;
      const maxAgeSec = Math.max(1, Math.floor(MAX_TRADE_AGE_MS / 1000));

      // Find intents that need recovery (to avoid "stuck pending/queued/executing" after crashes/restarts).
      // - pending/queued older than 30 seconds: likely never made it to a worker
      // - executing older than 2 minutes: likely crashed mid-flight
      const pendingIntents = await db
        .select()
        .from(executionIntents)
        .where(
          and(
            inArray(executionIntents.status, ["pending", "queued"]),
            sql`${executionIntents.createdAt} < NOW() - INTERVAL '30 seconds'`,
          ),
        );

      const stuckExecutingIntents = await db
        .select()
        .from(executionIntents)
        .where(
          and(
            eq(executionIntents.status, "executing"),
            sql`${executionIntents.updatedAt} < NOW() - INTERVAL '2 minutes'`,
          ),
        );

      // Special case: executing BUYs that are already stale by creation time.
      // These can happen if a process claimed them and died quickly; they might not meet the "updatedAt < 2 min" rule yet.
      // We skip them instead of re-queuing so the queue doesn't get clogged with doomed BUYs.
      const staleExecutingBuys = await db
        .select()
        .from(executionIntents)
        .where(
          and(
            eq(executionIntents.status, "executing"),
            eq(executionIntents.side, "BUY"),
            sql`${executionIntents.createdAt} < NOW() - (${maxAgeSec} * INTERVAL '1 second')`,
            sql`(${executionIntents.idempotencyKey} IS NULL OR ${executionIntents.idempotencyKey} NOT LIKE 'liquidate:%')`,
          ),
        );

      const intentsToRecover = [
        ...pendingIntents,
        ...stuckExecutingIntents,
        ...staleExecutingBuys,
      ];

      if (intentsToRecover.length === 0) {
        console.log("[Executor] No intents to recover");
        return 0;
      }

      console.log(
        `[Executor] Recovering ${intentsToRecover.length} intents... ` +
          `(pending/queued: ${pendingIntents.length}, stuck executing: ${stuckExecutingIntents.length}, stale executing BUY: ${staleExecutingBuys.length})`,
      );

      // Build a set of intent IDs that are known-stuck (executing > 2 min)
      // so we force-remove their BullMQ jobs even if they appear "active"
      const stuckIds = new Set(stuckExecutingIntents.map((i) => i.id));

      for (const intent of intentsToRecover) {
        // Check if job already exists in queue
        const existingJob = await this.queue?.getJob(intent.id);
        if (existingJob) {
          const state = await existingJob.getState();
          // If the intent is known-stuck, force-remove the stale BullMQ job
          if (stuckIds.has(intent.id) && state === "active") {
            console.log(
              `[Executor] Force-removing stale active job ${intent.id} (stuck executing)`,
            );
            await existingJob.remove().catch(() => {});
          } else if (
            state === "waiting" ||
            state === "active" ||
            state === "delayed" ||
            state === "prioritized"
          ) {
            console.log(
              `[Executor] Job ${intent.id} already in queue (${state}), skipping`,
            );
            continue;
          } else {
            // Job exists but in terminal state (completed/failed) - remove it and re-queue
            console.log(
              `[Executor] Job ${intent.id} in terminal state (${state}), removing and re-queuing`,
            );
            await existingJob.remove();
          }
        }

        // If this is an executing BUY that is already stale, skip it immediately.
        // (Do this BEFORE resetting status to pending/queued.)
        const isLiquidation =
          intent.idempotencyKey?.startsWith("liquidate:") === true;
        if (
          intent.status === "executing" &&
          intent.side === "BUY" &&
          !isLiquidation
        ) {
          // Use the intent.createdAt (DB time) as the canonical age reference for recovery decisions.
          // It matches observed_trade.createdAt timing and avoids app/DB timezone issues.
          const ageMs = Date.now() - new Date(intent.createdAt).getTime();
          if (ageMs > MAX_TRADE_AGE_MS) {
            await this.skipTrade(
              {
                executionIntentId: intent.id,
                observedTradeId: intent.observedTradeId,
                watchedAddressId: intent.watchedAddressId,
                marketId: intent.marketId,
                outcomeId: intent.outcomeId,
                side: "BUY",
                sourcePrice: intent.sourcePrice,
                scaledSize: intent.scaledSize,
              },
              "TRADE_TOO_OLD",
              {
                recovered: true,
                executingButStale: true,
                intentAgeMs: ageMs,
                intentAgeSec: (ageMs / 1000).toFixed(1),
                maxAgeSec: MAX_TRADE_AGE_MS / 1000,
              },
            );
            console.log(
              `[Executor] Skipped stale executing BUY intent ${intent.id} during recovery (${(ageMs / 1000).toFixed(1)}s old)`,
            );
            continue;
          }
        }

        // If this is a BUY intent, and its observed trade is already too old, skip it here instead of re-queuing.
        // (SELL/REDEEM are exempt from the age rule by design. Liquidations should also be exempt.)
        if (intent.side === "BUY" && !isLiquidation && intent.observedTradeId) {
          const observed = await db
            .select({ createdAt: observedTrades.createdAt })
            .from(observedTrades)
            .where(eq(observedTrades.id, intent.observedTradeId))
            .limit(1);

          const createdAt = observed[0]?.createdAt;
          if (createdAt) {
            const tradeAgeMs = Date.now() - new Date(createdAt).getTime();
            if (tradeAgeMs > MAX_TRADE_AGE_MS) {
              await this.skipTrade(
                {
                  executionIntentId: intent.id,
                  observedTradeId: intent.observedTradeId,
                  watchedAddressId: intent.watchedAddressId,
                  marketId: intent.marketId,
                  outcomeId: intent.outcomeId,
                  side: "BUY",
                  sourcePrice: intent.sourcePrice,
                  scaledSize: intent.scaledSize,
                },
                "TRADE_TOO_OLD",
                {
                  recovered: true,
                  tradeAgeMs,
                  tradeAgeSec: (tradeAgeMs / 1000).toFixed(1),
                  maxAgeSec: MAX_TRADE_AGE_MS / 1000,
                },
              );
              console.log(
                `[Executor] Skipped stale BUY intent ${intent.id} during recovery (${(tradeAgeMs / 1000).toFixed(1)}s old)`,
              );
              continue;
            }
          }
        }

        // Reset status before re-queueing
        await db
          .update(executionIntents)
          .set({ status: "pending", updatedAt: new Date() })
          .where(eq(executionIntents.id, intent.id));

        // Re-queue the intent
        const isSellOrRedeem =
          intent.side === "SELL" || intent.side === "REDEEM";
        const priority = isSellOrRedeem ? 1 : 10;
        // NOTE: we re-compute isLiquidation above for BUY skip logic; reuse it here.

        await this.queue?.add(
          "execute-trade",
          {
            executionIntentId: intent.id,
            observedTradeId: intent.observedTradeId,
            watchedAddressId: intent.watchedAddressId,
            marketId: intent.marketId,
            outcomeId: intent.outcomeId,
            side: intent.side as TradeSide,
            sourcePrice: intent.sourcePrice,
            scaledSize: intent.scaledSize,
            bypassKillSwitch: isLiquidation ? true : undefined,
          },
          {
            jobId: intent.id,
            priority,
            attempts: isSellOrRedeem ? 10 : 3,
            backoff: isSellOrRedeem
              ? { type: "fixed", delay: 2000 }
              : { type: "exponential", delay: 1000 },
          },
        );

        // Mark as queued after enqueue
        await db
          .update(executionIntents)
          .set({ status: "queued", updatedAt: new Date() })
          .where(eq(executionIntents.id, intent.id));

        console.log(
          `[Executor] Re-queued intent ${intent.id} (${intent.side})`,
        );
      }

      console.log(
        `[Executor] Recovery complete - ${intentsToRecover.length} intents re-queued`,
      );
      return intentsToRecover.length;
    } catch (error) {
      console.error("[Executor] Error recovering pending intents:", error);
      return 0;
    }
  }

  /**
   * Public recovery trigger (used by API routes/admin actions).
   */
  async recoverNow(): Promise<{ requeued: number }> {
    const requeued = await this.recoverPendingIntents();
    return { requeued };
  }

  /**
   * Stop the executor service
   */
  async stop(): Promise<void> {
    if (!this.isRunning) return;

    console.log("[Executor] Stopping executor service...");
    this.isRunning = false;

    if (this.staleOrderCheckInterval) {
      clearInterval(this.staleOrderCheckInterval);
      this.staleOrderCheckInterval = null;
    }

    if (this.staleBuyCullerInterval) {
      clearInterval(this.staleBuyCullerInterval);
      this.staleBuyCullerInterval = null;
    }

    if (this.recoveryInterval) {
      clearInterval(this.recoveryInterval);
      this.recoveryInterval = null;
    }

    if (this.worker) {
      await this.worker.close();
      this.worker = null;
    }

    if (this.queue) {
      await this.queue.close();
      this.queue = null;
    }

    console.log("[Executor] Stopped");
  }

  /**
   * Remove stale BUY intents from the BullMQ queue and mark them skipped.
   * Only applies to BUY (SELL/REDEEM are exempt by design).
   */
  private async cullStaleBuyIntents(): Promise<{ culled: number }> {
    // If the executor isn't running or queue isn't ready, skip.
    if (!this.isRunning || !this.queue) return { culled: 0 };

    const settings = await this.system.getSettings();
    const MAX_TRADE_AGE_MS = (settings.buyMaxAgeSeconds || 60) * 1000;
    const maxAgeSec = Math.max(1, Math.floor(MAX_TRADE_AGE_MS / 1000));

    // Find BUY intents that are pending/queued and older than the max age.
    // Use execution_intents.created_at as the age reference (it is created at the same time as observed_trades).
    const stale = await db
      .select()
      .from(executionIntents)
      .where(
        and(
          eq(executionIntents.side, "BUY"),
          inArray(executionIntents.status, ["pending", "queued"]),
          // Use DB clock to avoid app/DB timezone/clock skew issues
          sql`${executionIntents.createdAt} < NOW() - (${maxAgeSec} * INTERVAL '1 second')`,
          sql`(${executionIntents.idempotencyKey} IS NULL OR ${executionIntents.idempotencyKey} NOT LIKE 'liquidate:%')`,
        ),
      )
      .limit(200); // small batch to avoid long locks

    if (stale.length === 0) return { culled: 0 };

    let culled = 0;
    for (const intent of stale) {
      try {
        // Remove any queued job if present
        const job = await this.queue.getJob(intent.id);
        if (job) {
          await job.remove();
        }

        const ageMs = Date.now() - new Date(intent.createdAt).getTime();
        await this.skipTrade(
          {
            executionIntentId: intent.id,
            observedTradeId: intent.observedTradeId,
            watchedAddressId: intent.watchedAddressId,
            marketId: intent.marketId,
            outcomeId: intent.outcomeId,
            side: "BUY",
            sourcePrice: intent.sourcePrice,
            scaledSize: intent.scaledSize,
          },
          "TRADE_TOO_OLD",
          {
            culledFromQueue: true,
            intentStatus: intent.status,
            intentAgeMs: ageMs,
            intentAgeSec: (ageMs / 1000).toFixed(1),
            maxAgeSec: MAX_TRADE_AGE_MS / 1000,
          },
        );
        culled++;
      } catch (e) {
        console.warn(
          `[Executor] Failed to cull stale BUY intent ${intent.id}:`,
          e,
        );
      }
    }

    if (culled > 0) {
      console.log(`[Executor] Culled ${culled} stale BUY intents from queue`);
    }

    return { culled };
  }

  /**
   * Process an execution job
   */
  private async processJob(job: Job<ExecuteTradeJob>): Promise<void> {
    const data = job.data;
    const startTime = Date.now();

    console.log(
      `[Executor] Processing job ${job.id}: ${data.side} ${data.scaledSize} on market ${data.marketId}`,
    );

    try {
      // Idempotency guard: if we've already recorded an execution for this intent,
      // treat the job as already completed (do NOT mark as skipped).
      if (data.executionIntentId) {
        const existingExecution = await db
          .select({ id: executedTrades.id })
          .from(executedTrades)
          .where(eq(executedTrades.executionIntentId, data.executionIntentId))
          .limit(1);

        if (existingExecution.length > 0) {
          console.log(
            `[Executor] Intent ${data.executionIntentId} already has an executed trade, marking completed (idempotent)`,
          );
          await this.updateIntentStatus(data.executionIntentId, "completed");
          return;
        }

        // If the intent is already terminal, no-op.
        const intentRow = await db
          .select({ status: executionIntents.status })
          .from(executionIntents)
          .where(eq(executionIntents.id, data.executionIntentId))
          .limit(1);

        const status = intentRow[0]?.status;
        if (
          status === "completed" ||
          status === "skipped" ||
          status === "cancelled"
        ) {
          console.log(
            `[Executor] Intent ${data.executionIntentId} already terminal (${status}), skipping job`,
          );
          return;
        }
      }

      // Atomically claim the intent for execution (prevents double-execution across multiple workers/instances).
      if (data.executionIntentId) {
        const claimed = await db
          .update(executionIntents)
          .set({ status: "executing", updatedAt: new Date() })
          .where(
            and(
              eq(executionIntents.id, data.executionIntentId),
              inArray(executionIntents.status, ["pending", "queued"]),
            ),
          )
          .returning({ id: executionIntents.id });

        if (claimed.length === 0) {
          const current = await db
            .select({ status: executionIntents.status })
            .from(executionIntents)
            .where(eq(executionIntents.id, data.executionIntentId))
            .limit(1);

          const status = current[0]?.status;
          console.log(
            `[Executor] Intent ${data.executionIntentId} not claimable (status=${status}), skipping job`,
          );
          return;
        }
      }

      // Run all validations
      const validation = await this.validateExecution(data);

      if (!validation.valid) {
        // For rate limit exceeded: Re-queue instead of skipping
        // SELL/REDEEM have priority 1, BUY has priority 10 - so SELL/REDEEM always go first
        if (validation.reason === "RATE_LIMIT_EXCEEDED") {
          const isSellOrRedeem = data.side === "SELL" || data.side === "REDEEM";
          console.log(
            `[Executor] Rate limit hit for ${data.side} trade - will retry (${isSellOrRedeem ? "high priority" : "queued behind SELL/REDEEM"})`,
          );
          // Reset intent status to pending so recovery can pick it up if needed
          await db
            .update(executionIntents)
            .set({ status: "pending", updatedAt: new Date() })
            .where(eq(executionIntents.id, data.executionIntentId));
          throw new Error("RATE_LIMIT_RETRY"); // BullMQ will retry
        }

        await this.skipTrade(data, validation.reason!, validation.details);
        return;
      }

      // Execute the trade
      await this.executeTrade(data, startTime);
    } catch (error) {
      // Special case: we deliberately throw to trigger BullMQ retry, and we do NOT want to mark the intent failed.
      if (error instanceof Error && error.message === "RATE_LIMIT_RETRY") {
        console.warn(`[Executor] Rate limit retry for job ${job.id}`);
        throw error;
      }

      // If the trade fails due to insufficient funds, treat as a clean skip (do not retry forever).
      // This can still happen if balance changes between validation and execution.
      const msg = error instanceof Error ? error.message : String(error);
      if (data.side === "BUY" && /insufficient|balance|not enough/i.test(msg)) {
        console.warn(
          `[Executor] Insufficient balance error for job ${job.id} - skipping instead of failing: ${msg}`,
        );
        await this.skipTrade(data, "INSUFFICIENT_BALANCE", {
          message: msg,
          source: "executor",
        });
        return;
      }

      console.error(`[Executor] Error processing job ${job.id}:`, error);

      // Log system error
      await this.logSystemError({
        component: "executor",
        severity: "error",
        errorCode: "JOB_PROCESSING_FAILED",
        message: error instanceof Error ? error.message : "Unknown error",
        stackTrace: error instanceof Error ? error.stack : undefined,
        context: data,
      });

      // Update intent status
      await db
        .update(executionIntents)
        .set({
          status: "failed",
          lastError: error instanceof Error ? error.message : "Unknown error",
          retryCount: sql`${executionIntents.retryCount} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(executionIntents.id, data.executionIntentId));

      throw error; // Re-throw for BullMQ retry handling
    }
  }

  /**
   * Validate execution against all safety rules
   */
  private async validateExecution(
    data: ExecuteTradeJob,
  ): Promise<{
    valid: boolean;
    reason?: SkipReason;
    details?: Record<string, unknown>;
  }> {
    // Load the intent for special-case handling (e.g., liquidation bypass)
    const intent = data.executionIntentId
      ? (
          await db
            .select({
              id: executionIntents.id,
              idempotencyKey: executionIntents.idempotencyKey,
              observedTradeId: executionIntents.observedTradeId,
              status: executionIntents.status,
            })
            .from(executionIntents)
            .where(eq(executionIntents.id, data.executionIntentId))
            .limit(1)
        )[0]
      : undefined;

    const isLiquidation =
      !!intent?.idempotencyKey &&
      intent.idempotencyKey.startsWith("liquidate:");

    // Fetch settings once for all validation checks below
    const settings = await this.system.getSettings();

    // 0. RULE: Block any markets with "Biden" in the name (stale/problematic data)
    const observedTrade = data.observedTradeId
      ? await db
          .select()
          .from(observedTrades)
          .where(eq(observedTrades.id, data.observedTradeId))
          .limit(1)
      : [];

    if (observedTrade[0]?.marketQuestion?.toLowerCase().includes("biden")) {
      console.log(
        `[Executor] Blocking trade - banned market: "${observedTrade[0].marketQuestion}"`,
      );
      return { valid: false, reason: "MARKET_BLOCKED" };
    }

    // 0.5 RULE: Skip BUY trades older than N seconds (SELL/REDEEM always execute)
    // N is a runtime knob (system_state.buy_max_age_seconds) so you can tune on the fly.
    const MAX_TRADE_AGE_MS = (settings.buyMaxAgeSeconds || 60) * 1000;
    // NOTE: observed_trades table does not have observedAt; use createdAt (when our watcher saw it).
    if (data.side === "BUY" && observedTrade[0]?.createdAt) {
      const tradeAge =
        Date.now() - new Date(observedTrade[0].createdAt).getTime();
      if (tradeAge > MAX_TRADE_AGE_MS) {
        console.log(
          `[Executor] Skipping stale BUY trade - ${(tradeAge / 1000).toFixed(1)}s old (max: ${(MAX_TRADE_AGE_MS / 1000).toFixed(0)}s)`,
        );
        return {
          valid: false,
          reason: "TRADE_TOO_OLD",
          details: {
            tradeAgeMs: tradeAge,
            tradeAgeSec: (tradeAge / 1000).toFixed(1),
            maxAgeSec: MAX_TRADE_AGE_MS / 1000,
          },
        };
      }
    }

    // 1. Check global kill switch
    // NOTE: manual/emergency jobs (e.g. Liquidate All) may bypass the kill switch.
    // Kill switch blocks BUYs only. SELL/REDEEM should still execute so we can exit/redeem safely.
    if (
      settings.killSwitchActive === true &&
      data.side === "BUY" &&
      !data.bypassKillSwitch &&
      !isLiquidation
    ) {
      return { valid: false, reason: "KILL_SWITCH_ACTIVE" };
    }

    // 2. Check if address is still active and execution enabled
    const address = await db
      .select()
      .from(watchedAddresses)
      .where(eq(watchedAddresses.id, data.watchedAddressId))
      .limit(1);

    if (!address[0]) {
      return { valid: false, reason: "ADDRESS_DISABLED" };
    }

    if (!address[0].isActive || address[0].removedAt) {
      return { valid: false, reason: "ADDRESS_DISABLED" };
    }

    if (!address[0].executionEnabled) {
      // Allow emergency/manual liquidation SELLs to run even if the address is "paused".
      // This is important for the special "execution wallet" watched-address row we create
      // purely for attribution of manual ops (we keep it paused so the watcher won't poll it).
      const isEmergencySellOrRedeem =
        (data.side === "SELL" || data.side === "REDEEM") &&
        (data.bypassKillSwitch || isLiquidation);
      if (!isEmergencySellOrRedeem) {
        return { valid: false, reason: "EXECUTION_DISABLED" };
      }
    }

    // 3. Check rate limits (trades per minute)
    if (!this.checkTradeRateLimit()) {
      return { valid: false, reason: "RATE_LIMIT_EXCEEDED" };
    }

    // 4. Check max open positions (BUY only)
    // SELL/REDEEM reduce exposure, and liquidation should never be blocked here.
    if (data.side === "BUY") {
      const existingPosition = await db
        .select({ id: positions.id })
        .from(positions)
        .where(
          and(
            eq(positions.watchedAddressId, data.watchedAddressId),
            eq(positions.marketId, data.marketId),
            eq(positions.outcomeId, data.outcomeId),
            eq(positions.isOpen, true),
          ),
        )
        .limit(1);

      if (existingPosition.length === 0) {
        const openPositionsCount = await this.getOpenPositionsCount();
        // Use DB-backed runtime setting so dashboard updates apply immediately.
        // Fall back to env-config only if the setting is missing.
        const maxOpenPositions = Number(
          settings.maxOpenPositions || config.safety.maxOpenPositions,
        );

        if (openPositionsCount >= maxOpenPositions) {
          return {
            valid: false,
            reason: "MAX_POSITIONS_REACHED",
            details: {
              currentPositions: openPositionsCount,
              max: maxOpenPositions,
            },
          };
        }
      }
    }

    // 5. Check max exposure per market (for BUY only)
    if (data.side === "BUY") {
      const currentExposure = await this.getMarketExposure(data.marketId);
      // Exposure is measured in USD cost basis (sum of open positions.totalCost).
      // So the incremental exposure for a BUY is (scaledSize * sourcePrice).
      const tradeCost = toDecimal(data.scaledSize).times(
        toDecimal(data.sourcePrice),
      );
      const newExposure = toDecimal(currentExposure).plus(tradeCost);

      // Enforce BOTH:
      // - Absolute max exposure per market (safety backstop)
      // - Percent-of-balance cap (maxMarketPercent) based on the current trading base

      // Only check exposure caps if ignoreExposureCaps is NOT enabled
      // Note: balance check and price deviation check still apply even when ignoring exposure caps
      // Dry run: use simulated_wallet_balance (single source of truth for cash).
      // Live: use on-chain USDC.e balance.
      let dryRunCash: Decimal | null = null;
      if (settings.dryRunMode === true) {
        const simBal = await this.system.getSimulatedWalletBalance();
        dryRunCash = toDecimal(simBal);
      }

      if (settings.ignoreExposureCaps !== true) {
        const absoluteCap = toDecimal(
          settings.maxExposurePerMarket || config.safety.maxExposurePerMarket,
        );
        const balanceForCap = dryRunCash ?? toDecimal(settings.accountBalance || 0);
        const percentCap = balanceForCap
          .times(toDecimal(settings.maxMarketPercent || 0))
          .div(100);
        const effectiveCap = Decimal.min(absoluteCap, percentCap);

        if (newExposure.greaterThan(effectiveCap)) {
          return {
            valid: false,
            reason: "MAX_EXPOSURE_REACHED",
            details: {
              currentExposure,
              tradeCost: tradeCost.toFixed(8),
              newExposure: newExposure.toFixed(8),
              max: effectiveCap.toFixed(8),
              absoluteCap: absoluteCap.toFixed(8),
              percentCap: percentCap.toFixed(8),
              balanceForCap: balanceForCap.toFixed(2),
              maxMarketPercent: settings.maxMarketPercent,
            },
          };
        }
      }

      // 5.5 Check available wallet balance (BUY only)
      const estimatedCost = tradeCost; // we place a LIMIT order at sourcePrice
      // Small buffer for fees/slippage; keep it small so $100 tests still place trades.
      const buffer = Decimal.max(
        toDecimal("0.10"),
        estimatedCost.times(toDecimal("0.01")),
      ); // max($0.10, 1%)
      const required = estimatedCost.plus(buffer);

      // Dry run: use simulated wallet balance. Live: use on-chain USDC.e balance.
      const available = dryRunCash ?? toDecimal(settings.accountBalance || 0);

      if (available.lessThan(required)) {
        return {
          valid: false,
          reason: "INSUFFICIENT_BALANCE",
          details: {
            available: available.toFixed(2),
            estimatedCost: estimatedCost.toFixed(2),
            buffer: buffer.toFixed(2),
            required: required.toFixed(2),
            note: settings.dryRunMode
              ? "DRY RUN: Simulated wallet balance (tracks cash flow)"
              : "LIVE: On-chain USDC.e balance",
          },
        };
      }
    }

    // 6. Check price deviation for both BUY and SELL trades
    const priceValidation = await this.validatePrice(data, address[0]);
    if (!priceValidation.valid) {
      return priceValidation;
    }

    return { valid: true };
  }

  /**
   * Validate price against deviation threshold
   * - BUY: unfavorable if price went UP (paying more) - apply threshold
   * - SELL: ALWAYS EXECUTE regardless of price (exit positions ASAP)
   */
  private async validatePrice(
    data: ExecuteTradeJob,
    address: typeof watchedAddresses.$inferSelect,
  ): Promise<{
    valid: boolean;
    reason?: SkipReason;
    details?: Record<string, unknown>;
  }> {
    try {
      const executionMode = config.safety.executionPriceMode || "SOURCE";
      const maxSlippagePct = Number(config.safety.buyMaxSlippagePct ?? 0);

      // SELL trades ALWAYS execute - no price validation, exit positions immediately
      if (data.side === "SELL") {
        console.log(
          `[Executor] SELL trade - executing immediately (no price threshold)`,
        );
        if (executionMode === "CURRENT") {
          const currentPrice = await this.client.getPrice(data.outcomeId);
          if (currentPrice) {
            data.executionPrice = currentPrice;
          }
        }
        return { valid: true };
      }

      // Fetch current price (only needed for BUY)
      const currentPrice = await this.client.getPrice(data.outcomeId);

      if (!currentPrice) {
        console.log(
          `[Executor] Could not fetch current price for ${data.outcomeId}, proceeding with caution`,
        );
        return { valid: true };
      }

      // Never BUY at $1.00 (or above) - no upside.
      if (toDecimal(currentPrice).greaterThanOrEqualTo(toDecimal("0.999"))) {
        return {
          valid: false,
          reason: "PRICE_MOVED_UNFAVORABLY",
          details: {
            currentPrice,
            note: "BUY blocked at/near $1.00",
          },
        };
      }

      // Calculate deviation with side awareness
      const { deviation, isUnfavorable, direction } = calculatePriceDeviation(
        data.sourcePrice,
        currentPrice,
        data.side,
      );

      const threshold = parseFloat(address.priceDeviationThreshold);

      console.log(
        `[Executor] Price check [${data.side}]: source=${data.sourcePrice}, current=${currentPrice}, ` +
          `deviation=${deviation}% (${direction}), threshold=${threshold}%, unfavorable=${isUnfavorable}`,
      );

      const deviationPct = parseFloat(deviation);
      const allowWithinSlippage =
        maxSlippagePct > 0 && deviationPct <= maxSlippagePct;

      if (isUnfavorable && deviationPct > threshold) {
        if (executionMode === "MARKET") {
          if (!allowWithinSlippage) {
            return {
              valid: false,
              reason: "PRICE_MOVED_UNFAVORABLY",
              details: {
                sourcePrice: data.sourcePrice,
                currentPrice,
                deviation,
                threshold,
                maxSlippagePct,
                direction,
                side: data.side,
                executionMode,
              },
            };
          }
          console.log(
            `[Executor] MARKET BUY allowed within max slippage ${maxSlippagePct}% (deviation=${deviationPct}%)`,
          );
        } else if (allowWithinSlippage) {
          console.log(
            `[Executor] Allowing BUY despite unfavorable move (${deviationPct}%) within max slippage ${maxSlippagePct}%`,
          );
        } else {
          return {
            valid: false,
            reason: "PRICE_MOVED_UNFAVORABLY",
            details: {
              sourcePrice: data.sourcePrice,
              currentPrice,
              deviation,
              threshold,
              maxSlippagePct,
              direction,
              side: data.side,
              executionMode,
            },
          };
        }
      }

      // Update intent with current price
      await db
        .update(executionIntents)
        .set({ priceAtCreation: currentPrice })
        .where(eq(executionIntents.id, data.executionIntentId));

      if (executionMode === "CURRENT") {
        data.executionPrice = currentPrice;
      }

      return { valid: true };
    } catch (error) {
      console.error("[Executor] Error validating price:", error);
      // If we can't validate price, proceed with caution but log warning
      return { valid: true };
    }
  }

  /**
   * Execute the trade
   */
  private async executeTrade(
    data: ExecuteTradeJob,
    startTime: number,
  ): Promise<void> {
    // Spread-aware limit pricing: fetch the OPPOSITE side of the book
    // BUY → get the ask (sell-side price), SELL → get the bid (buy-side price)
    // This makes us a taker at the current best price with explicit price protection
    const isBuy = data.side === "BUY";

    // Fetch both prices in parallel to save ~50-150ms
    const [limitResult, preExecResult] = await Promise.allSettled([
      this.client.getPrice(data.outcomeId, isBuy ? "sell" : "buy"),
      this.client.getPrice(data.outcomeId, data.side.toLowerCase() as "buy" | "sell"),
    ]);
    const limitPrice = limitResult.status === "fulfilled" ? limitResult.value : null;
    const preExecutionPrice = preExecResult.status === "fulfilled" ? preExecResult.value : null;

    console.log(
      `[Executor] Executing trade: ${data.side} ${data.scaledSize} @ market ${data.marketId}`,
    );
    console.log(
      `[Executor] Spread-aware pricing - ${isBuy ? "Ask" : "Bid"}: $${limitPrice || "N/A"} | Same-side: $${preExecutionPrice || "N/A"} | Whale: $${data.sourcePrice}`,
    );

    // Place FAK (Fill and Kill) order with limit price at the bid/ask
    // FAK = fill what's available at our limit price or better, cancel remainder
    const result = await this.client.placeOrder({
      tokenId: data.outcomeId,
      side: data.side,
      size: data.scaledSize,
      price: limitPrice || undefined,
    });

    const executionLatency = Date.now() - startTime;

    // Handle non-fills (FAK order may partially fill or not fill at all)
    const filledSizeNum = parseFloat(result.filledSize || data.scaledSize);

    if (result.status === "failed" || filledSizeNum === 0) {
      console.log(`[Executor] FAK limit order did not fill`);
      await this.skipTrade(data, "PRICE_MOVED_UNFAVORABLY", {
        reason:
          "FAK limit order did not fill - insufficient liquidity or price moved",
        requestedSize: data.scaledSize,
        limitPrice: limitPrice,
        whalePrice: data.sourcePrice,
        marketPriceAtExecution: preExecutionPrice,
      });
      return;
    }

    // FAK orders may partially fill - filledSize reflects what actually executed

    const settings = await this.system.getSettings();

    // CRITICAL: Query the actual order to get the REAL fill price from Polymarket
    // The initial placeOrder response often doesn't include the execution price
    let priceSource = "placeOrder response";
    if (!result.avgPrice && result.orderId && !settings.dryRunMode) {
      console.log(
        `[Executor] Fetching actual fill price from order ${result.orderId}...`,
      );
      
      // Retry logic - sometimes the order needs time to be fully processed
      const maxRetries = 3;
      const retryDelays = [300, 700, 1500]; // Increasing delays
      
      for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
          // Wait before querying (longer on retries)
          await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
          
          const orderStatus = await this.client.getOrderStatus(result.orderId);
          if (orderStatus?.avgPrice) {
            result.avgPrice = orderStatus.avgPrice;
            result.filledSize = orderStatus.filledSize || result.filledSize;
            priceSource = "order status API (actual fill price)";
            console.log(
              `[Executor] Got actual fill price from order (attempt ${attempt + 1}): $${result.avgPrice} (filled: ${result.filledSize})`,
            );
            break; // Success - exit retry loop
          } else if (attempt < maxRetries - 1) {
            console.log(
              `[Executor] Order status attempt ${attempt + 1} didn't include fill price, retrying...`,
            );
          } else {
            console.warn(
              `[Executor] Order status didn't include fill price after ${maxRetries} attempts:`,
              orderStatus,
            );
          }
        } catch (error) {
          if (attempt < maxRetries - 1) {
            console.log(
              `[Executor] Order status fetch attempt ${attempt + 1} failed, retrying...`,
            );
          } else {
            console.warn(
              `[Executor] Failed to fetch order status for ${result.orderId} after ${maxRetries} attempts:`,
              error,
            );
          }
        }
      }
    }

    // Fallback: use pre-execution market price if we still don't have a price
    if (!result.avgPrice && preExecutionPrice) {
      result.avgPrice = preExecutionPrice;
      priceSource = "pre-execution market price (fallback)";
      console.warn(
        `[Executor] Using pre-execution market price as fallback: $${preExecutionPrice}`,
      );
    }

    // Ensure we always have a price - last resort fallback to source price
    const effectiveAvgPrice = result.avgPrice || preExecutionPrice || data.sourcePrice;
    if (!result.avgPrice) {
      priceSource = "whale/source price (INACCURATE - could not get actual fill)";
    }
    
    console.log(
      `[Executor] Price resolution: $${effectiveAvgPrice} (source: ${priceSource}) | Whale: $${data.sourcePrice} | Pre-exec: $${preExecutionPrice || "N/A"}`,
    );
    if (!effectiveAvgPrice) {
      console.error(
        `[Executor] CRITICAL: No price available for trade (result.avgPrice=${result.avgPrice}, data.sourcePrice=${data.sourcePrice})`,
      );
      await this.skipTrade(data, "PRICE_MOVED_UNFAVORABLY", {
        reason: "No execution price available",
        resultAvgPrice: result.avgPrice,
        sourcePrice: data.sourcePrice,
      });
      return;
    }

    // Calculate slippage if we have both prices
    let slippage: string | undefined;
    if (data.sourcePrice) {
      const sourcePrice = toDecimal(data.sourcePrice);
      const execPrice = toDecimal(effectiveAvgPrice);
      slippage = execPrice
        .minus(sourcePrice)
        .dividedBy(sourcePrice)
        .times(100)
        .abs()
        .toFixed(6);
    }

    // Use actual filled size for all downstream calculations
    const actualFilledSize = result.filledSize || data.scaledSize;
    if (!actualFilledSize) {
      console.error(
        `[Executor] CRITICAL: No size available for trade (result.filledSize=${result.filledSize}, data.scaledSize=${data.scaledSize})`,
      );
      await this.skipTrade(data, "PRICE_MOVED_UNFAVORABLY", {
        reason: "No execution size available",
        resultFilledSize: result.filledSize,
        scaledSize: data.scaledSize,
      });
      return;
    }

    // Calculate P/L for SELL/REDEEM trades
    let realizedPnl: string | undefined;
    if (data.side === "SELL" || data.side === "REDEEM") {
      // Look up the position to get the average entry price
      const position = await db
        .select()
        .from(positions)
        .where(
          and(
            eq(positions.marketId, data.marketId),
            eq(positions.outcomeId, data.outcomeId),
            eq(positions.watchedAddressId, data.watchedAddressId),
          ),
        )
        .limit(1);

      if (position[0]) {
        const avgEntryPrice = toDecimal(position[0].averageEntryPrice);
        const exitPrice = toDecimal(effectiveAvgPrice);
        const size = toDecimal(actualFilledSize);

        if (data.side === "REDEEM") {
          // For REDEEM: P/L = (1 - avgEntryPrice) * size (if winning outcome)
          // or P/L = -avgEntryPrice * size (if losing outcome)
          // Since we're redeeming, we assume winning outcome
          realizedPnl = toDecimal("1")
            .minus(avgEntryPrice)
            .times(size)
            .toFixed(8);
        } else {
          // For SELL: P/L = (exitPrice - avgEntryPrice) * size
          realizedPnl = exitPrice.minus(avgEntryPrice).times(size).toFixed(8);
        }

        console.log(
          `[Executor] Calculated P/L for ${data.side}: $${realizedPnl} (entry: ${avgEntryPrice}, exit: ${exitPrice})`,
        );
      }
    }

    // Record executed trade (use null instead of undefined for optional fields)
    // DB enforces uniqueness by executionIntentId; if we hit a duplicate, treat as idempotent.
    // FOK orders are always "filled" (100%) if they succeed
    const tradeStatus =
      result.status === "simulated" ? "filled" : result.status || "filled";

    try {
      // Calculate total cost (size * price)
      const totalCostValue = toDecimal(actualFilledSize)
        .times(toDecimal(effectiveAvgPrice))
        .toFixed(8);

      await db.insert(executedTrades).values({
        executionIntentId: data.executionIntentId ?? null,
        watchedAddressId: data.watchedAddressId,
        observedTradeId: data.observedTradeId ?? null,
        orderId: result.orderId,
        marketId: data.marketId,
        outcomeId: data.outcomeId,
        side: data.side,
        requestedPrice: data.sourcePrice,
        executedPrice: effectiveAvgPrice,
        requestedSize: data.scaledSize,
        executedSize: actualFilledSize,
        slippage,
        totalCost: totalCostValue,
        realizedPnl,
        status: tradeStatus,
        executionLatencyMs: executionLatency,
        rawResponse: result,
        executedAt: new Date(),
      });
    } catch (e: any) {
      // postgres unique violation
      if (e?.code === "23505" && data.executionIntentId) {
        console.warn(
          `[Executor] Duplicate executed_trades for intent ${data.executionIntentId} (unique constraint) - treating as idempotent`,
        );
        await this.updateIntentStatus(data.executionIntentId, "completed");
        return;
      }
      throw e;
    }

    // Update execution intent
    await this.updateIntentStatus(data.executionIntentId, "completed");

    // Update position (pass effective values to ensure consistency)
    await this.updatePosition(data, {
      ...result,
      filledSize: actualFilledSize,
      avgPrice: effectiveAvgPrice,
    });

    // Update simulated wallet balance (dry run mode only)
    if (settings.dryRunMode) {
      const filledSizeNum = parseFloat(actualFilledSize);
      const avgPriceNum = parseFloat(effectiveAvgPrice);
      
      if (data.side === "BUY") {
        // Deduct the cost of buying shares
        const cost = filledSizeNum * avgPriceNum;
        await this.system.adjustSimulatedWalletBalance(-cost, `BUY ${filledSizeNum.toFixed(2)} @ $${avgPriceNum.toFixed(4)}`);
      } else if (data.side === "SELL") {
        // Add proceeds from selling shares (includes P/L)
        const proceeds = filledSizeNum * avgPriceNum;
        await this.system.adjustSimulatedWalletBalance(proceeds, `SELL ${filledSizeNum.toFixed(2)} @ $${avgPriceNum.toFixed(4)}`);
      } else if (data.side === "REDEEM") {
        // Redemption at $1 per share for winning outcome
        const proceeds = filledSizeNum * 1.0;
        await this.system.adjustSimulatedWalletBalance(proceeds, `REDEEM ${filledSizeNum.toFixed(2)} shares`);
      }
    }

    // Track execution for real-time stats
    getTradeActivityTracker().trackExecuted();

    // Increment trade counter
    this.tradesThisMinute++;

    // Calculate and log price comparison
    const whalePriceNum = parseFloat(data.sourcePrice || effectiveAvgPrice);
    const ourPriceNum = parseFloat(effectiveAvgPrice);
    const priceDiff = ourPriceNum - whalePriceNum;
    const priceDiffPct = (priceDiff / whalePriceNum) * 100;
    const priceDirection =
      data.side === "BUY"
        ? priceDiff > 0
          ? "WORSE (paid more)"
          : priceDiff < 0
            ? "BETTER (paid less)"
            : "SAME"
        : priceDiff > 0
          ? "BETTER (sold higher)"
          : priceDiff < 0
            ? "WORSE (sold lower)"
            : "SAME";

    console.log(
      `[Executor] ✓ Trade executed: ${result.orderId} (${executionLatency}ms)\n` +
        `           Whale price: $${whalePriceNum.toFixed(4)} | Our price: $${ourPriceNum.toFixed(4)}\n` +
        `           Difference: ${priceDiff >= 0 ? "+" : ""}$${priceDiff.toFixed(4)} (${priceDiffPct >= 0 ? "+" : ""}${priceDiffPct.toFixed(2)}%) - ${priceDirection}`,
    );
  }

  /**
   * Skip a trade and record the reason
   */
  private async skipTrade(
    data: ExecuteTradeJob,
    reason: SkipReason,
    details?: Record<string, unknown>,
  ): Promise<void> {
    console.log(`[Executor] Skipping trade: ${reason}`, details);

    // Record skipped trade (use null instead of undefined for optional fields)
    await db.insert(skippedTrades).values({
      observedTradeId: data.observedTradeId ?? null,
      watchedAddressId: data.watchedAddressId,
      executionIntentId: data.executionIntentId ?? null,
      reason,
      details: details || null,
      sourcePrice: data.sourcePrice,
      currentPrice: (details?.currentPrice as string) ?? null,
      priceDeviation: (details?.deviation as string) ?? null,
      thresholdAtTime: (details?.threshold as string) ?? null,
    });

    // Update execution intent (only if we have an intent ID)
    if (data.executionIntentId) {
      await db
        .update(executionIntents)
        .set({
          status: "skipped",
          lastError: reason,
          updatedAt: new Date(),
        })
        .where(eq(executionIntents.id, data.executionIntentId));
    }
  }

  /**
   * Update position after trade execution
   * Uses UPSERT logic: updates existing open position or creates new one
   */
  private async updatePosition(
    data: ExecuteTradeJob,
    result: { filledSize?: string; avgPrice?: string },
  ): Promise<void> {
    const filledSize = result.filledSize || data.scaledSize;
    const avgPrice = result.avgPrice || data.sourcePrice;

    // Find existing position row for this (address, market, outcome).
    // NOTE: positions table has a UNIQUE constraint on (watchedAddressId, marketId, outcomeId),
    // so we must treat this as a single updatable row and "re-open" it on new BUYs if previously closed.
    const existing = await db
      .select()
      .from(positions)
      .where(
        and(
          eq(positions.watchedAddressId, data.watchedAddressId),
          eq(positions.marketId, data.marketId),
          eq(positions.outcomeId, data.outcomeId),
        ),
      )
      .limit(1);

    if (existing[0]) {
      // Update existing position
      const position = existing[0];
      const currentSize = toDecimal(position.size);
      const currentCost = toDecimal(position.totalCost);
      const tradeSize = toDecimal(filledSize);
      const tradePrice = toDecimal(avgPrice);

      if (data.side === "BUY") {
        // If previously closed, "re-open" with fresh cost basis (keep realized P/L history)
        const baseSize = position.isOpen ? currentSize : toDecimal(0);
        const baseCost = position.isOpen ? currentCost : toDecimal(0);

        const newSize = baseSize.plus(tradeSize);
        const newCost = baseCost.plus(tradeSize.times(tradePrice));
        const newAvgPrice = newSize.isZero()
          ? toDecimal(0)
          : newCost.dividedBy(newSize);

        await db
          .update(positions)
          .set({
            size: newSize.toFixed(8),
            totalCost: newCost.toFixed(8),
            averageEntryPrice: newAvgPrice.toFixed(8),
            lastPrice: avgPrice,
            isOpen: true,
            closedAt: null,
            updatedAt: new Date(),
          })
          .where(eq(positions.id, position.id));
      } else if (data.side === "SELL") {
        // Reduce position (cannot go below 0). Realized P/L is computed against average entry cost.
        const avgEntry = toDecimal(position.averageEntryPrice);
        const sellSize = Decimal.min(currentSize, tradeSize);
        const newSize = currentSize.minus(sellSize);

        const pnl = sellSize.times(tradePrice.minus(avgEntry));
        const newRealizedPnl = toDecimal(position.realizedPnl).plus(pnl);

        // IMPORTANT:
        // - For PARTIAL sells: keep totalCost as remaining open cost basis.
        // - For FULL close: preserve the final closed snapshot (size/cost/entry) for UI + audit trail.
        //   Closed positions are excluded from exposure sums, so keeping these fields is safe.
        const isClosing = newSize.isZero();
        const newCost = isClosing ? currentCost : avgEntry.times(newSize);
        const sizeToPersist = isClosing ? currentSize : newSize;

        await db
          .update(positions)
          .set({
            size: sizeToPersist.toFixed(8),
            totalCost: newCost.toFixed(8),
            realizedPnl: newRealizedPnl.toFixed(8),
            // IMPORTANT: once a position is fully closed, it can no longer have unrealized P/L.
            // If we don't zero this, stale negative unrealized from the price updater will keep
            // dragging global P/L lower than the wallet actually experienced.
            unrealizedPnl: isClosing ? "0" : position.unrealizedPnl,
            lastPrice: avgPrice,
            isOpen: !isClosing,
            closedAt: isClosing ? new Date() : null,
            updatedAt: new Date(),
          })
          .where(eq(positions.id, position.id));
      } else if (data.side === "REDEEM") {
        // Close position with redemption
        const avgEntry = toDecimal(position.averageEntryPrice);
        // Assume redeem at $1 for winning outcome, $0 for losing
        const redeemPrice = toDecimal(1); // This should be determined by market settlement
        const pnl = currentSize.times(redeemPrice.minus(avgEntry));
        const newRealizedPnl = toDecimal(position.realizedPnl).plus(pnl);

        await db
          .update(positions)
          .set({
            // Preserve closed snapshot fields for UI + audit trail.
            // Closed positions are excluded from exposure sums, so this won't affect risk limits.
            size: currentSize.toFixed(8),
            totalCost: currentCost.toFixed(8),
            averageEntryPrice: position.averageEntryPrice,
            unrealizedPnl: "0",
            realizedPnl: newRealizedPnl.toFixed(8),
            lastPrice: position.lastPrice ?? redeemPrice.toFixed(8),
            isOpen: false,
            closedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(positions.id, position.id));
      }
    } else if (data.side === "BUY") {
      // Create new position (first time we've ever seen this market/outcome for this watched address)
      const tradeSize = toDecimal(filledSize);
      const tradePrice = toDecimal(avgPrice);

      // PRIORITY: Use fallback data from observed trade (already validated in watcher)
      // Only try fresh API if we don't have fallback data
      let marketSlug = data.marketSlug;
      let marketQuestion = data.marketQuestion;
      let outcomeName = data.outcomeName;

      // Only fetch fresh data if we don't have the question from observed trade
      if (!marketQuestion) {
        try {
          const market = await this.client.getGammaMarket(data.marketId);
          if (market && market.question) {
            marketSlug = market.slug;
            marketQuestion = market.question;

            // Resolve outcome name from clobTokenIds/outcomes mapping
            if (market.clobTokenIds && market.outcomes) {
              const tokenIds: string[] =
                typeof market.clobTokenIds === "string"
                  ? JSON.parse(market.clobTokenIds)
                  : market.clobTokenIds;
              const outcomes: string[] =
                typeof market.outcomes === "string"
                  ? JSON.parse(market.outcomes)
                  : market.outcomes;
              const idx = tokenIds.indexOf(data.outcomeId);
              if (idx >= 0 && idx < outcomes.length) {
                outcomeName = outcomes[idx];
              }
            }
          }
        } catch (error) {
          console.warn(`[Executor] Failed to fetch fresh market data`);
        }
      }

      // Validate we have market data
      if (!marketQuestion) {
        console.warn(
          `[Executor] Cannot create position: no market data available for ${data.marketId}`,
        );
        await this.logSystemError({
          component: "executor",
          severity: "warning",
          errorCode: "POSITION_TRACKING_FAILED",
          message: `Position not created: no market data for ${data.marketId}`,
          context: {
            marketId: data.marketId,
            observedTradeId: data.observedTradeId,
            watchedAddressId: data.watchedAddressId,
          },
        });
        return;
      }

      // Check for banned markets
      if (marketQuestion.toLowerCase().includes("biden")) {
        console.warn(
          `[Executor] BLOCKED position creation - banned market: "${marketQuestion}"`,
        );
        return; // Don't log error, just skip silently
      }

      // Use upsert to handle race condition where two concurrent BUYs both try to create
      const tradeSizeStr = tradeSize.toFixed(8);
      const tradeCostStr = tradeSize.times(tradePrice).toFixed(8);

      await db
        .insert(positions)
        .values({
          watchedAddressId: data.watchedAddressId,
          marketId: data.marketId,
          marketSlug: marketSlug,
          marketQuestion: marketQuestion,
          outcomeName: outcomeName,
          outcomeId: data.outcomeId,
          size: tradeSizeStr,
          averageEntryPrice: tradePrice.toFixed(8),
          totalCost: tradeCostStr,
          lastPrice: avgPrice,
        })
        .onConflictDoUpdate({
          target: [
            positions.watchedAddressId,
            positions.marketId,
            positions.outcomeId,
          ],
          set: {
            // If position already exists (race condition), add to it instead
            // Cast back to numeric for the math, then to text for storage
            size: sql`(COALESCE(${positions.size}::numeric, 0) + ${tradeSizeStr}::numeric)`,
            totalCost: sql`(COALESCE(${positions.totalCost}::numeric, 0) + ${tradeCostStr}::numeric)`,
            averageEntryPrice: sql`((COALESCE(${positions.totalCost}::numeric, 0) + ${tradeCostStr}::numeric) / NULLIF(COALESCE(${positions.size}::numeric, 0) + ${tradeSizeStr}::numeric, 0))`,
            lastPrice: avgPrice,
            isOpen: true,
            closedAt: sql`NULL`,
            updatedAt: new Date(),
          },
        });

      console.log(
        `[Executor] Created/updated position: ${marketQuestion} - ${outcomeName || "Unknown"} (${tradeSize.toFixed(2)} shares)`,
      );
    }

    // After any BUY, update max invested high water mark for this wallet
    if (data.side === "BUY") {
      await this.updateMaxInvestedAmount(data.watchedAddressId);
    }
  }

  /**
   * Update the max invested high water mark for a watched address
   * Called after BUY trades to track peak capital usage
   */
  private async updateMaxInvestedAmount(
    watchedAddressId: string,
  ): Promise<void> {
    try {
      // Calculate current total invested (sum of open position costs)
      const result = await db
        .select({
          totalInvested: sql<string>`COALESCE(SUM(${positions.totalCost}::numeric), 0)`,
        })
        .from(positions)
        .where(
          and(
            eq(positions.watchedAddressId, watchedAddressId),
            eq(positions.isOpen, true),
          ),
        );

      const currentInvested = parseFloat(result[0]?.totalInvested || "0");

      // Get current max
      const address = await db
        .select({ maxInvested: watchedAddresses.maxInvestedAmount })
        .from(watchedAddresses)
        .where(eq(watchedAddresses.id, watchedAddressId))
        .limit(1);

      const currentMax = parseFloat(address[0]?.maxInvested || "0");

      // Update if current exceeds max
      if (currentInvested > currentMax) {
        await db
          .update(watchedAddresses)
          .set({
            maxInvestedAmount: currentInvested.toFixed(8),
            updatedAt: new Date(),
          })
          .where(eq(watchedAddresses.id, watchedAddressId));

        console.log(
          `[Executor] Updated max invested for wallet: $${currentMax.toFixed(2)} → $${currentInvested.toFixed(2)}`,
        );
      }
    } catch (error) {
      // Non-critical, just log and continue
      console.warn("[Executor] Failed to update max invested amount:", error);
    }
  }

  /**
   * Check trade rate limit
   */
  private checkTradeRateLimit(): boolean {
    // Reset counter if minute has passed
    if (Date.now() - this.lastMinuteReset > 60000) {
      this.tradesThisMinute = 0;
      this.lastMinuteReset = Date.now();
    }

    return this.tradesThisMinute < config.safety.maxTradesPerMinute;
  }

  /**
   * Get count of open positions
   */
  private async getOpenPositionsCount(): Promise<number> {
    const result = await db
      .select({ count: sql<number>`count(*)` })
      .from(positions)
      .where(eq(positions.isOpen, true));

    return Number(result[0]?.count || 0);
  }

  /**
   * Get current exposure for a market
   */
  private async getMarketExposure(marketId: string): Promise<string> {
    const result = await db
      .select({ total: sql<string>`coalesce(sum(${positions.totalCost}), 0)` })
      .from(positions)
      .where(and(eq(positions.marketId, marketId), eq(positions.isOpen, true)));

    return result[0]?.total || "0";
  }

  /**
   * Update execution intent status
   */
  private async updateIntentStatus(
    intentId: string | null | undefined,
    status: string,
  ): Promise<void> {
    // Skip if no intent ID (e.g., manual liquidations)
    if (!intentId) return;

    await db
      .update(executionIntents)
      .set({
        status,
        updatedAt: new Date(),
        executedAt: status === "completed" ? new Date() : undefined,
      })
      .where(eq(executionIntents.id, intentId));
  }

  /**
   * Log a system error
   */
  private async logSystemError(params: {
    component: string;
    message: string;
    severity?: string;
    errorCode?: string;
    stackTrace?: string;
    context?: unknown;
  }): Promise<void> {
    try {
      const severity = params.severity ?? "error";
      await db.insert(systemErrors).values({
        component: params.component,
        severity,
        errorCode: params.errorCode,
        message: params.message,
        stackTrace: params.stackTrace,
        context: params.context
          ? JSON.parse(JSON.stringify(params.context))
          : null,
      });
    } catch (error) {
      console.error("[Executor] Failed to log system error:", error);
    }
  }

  /**
   * Cancel stale LIVE orders that haven't filled
   * Orders older than STALE_ORDER_TIMEOUT_MS (default 2 minutes) are cancelled
   */
  async cancelStaleOrders(): Promise<{ checked: number; cancelled: number }> {
    const cutoffTime = new Date(Date.now() - this.STALE_ORDER_TIMEOUT_MS);
    const cutoffIso = cutoffTime.toISOString();

    // Find LIVE orders older than the cutoff
    const staleOrders = await db
      .select()
      .from(executedTrades)
      .where(
        and(
          eq(executedTrades.status, "LIVE"),
          sql`${executedTrades.createdAt} < ${cutoffIso}::timestamp`,
        ),
      );

    if (staleOrders.length === 0) {
      return { checked: 0, cancelled: 0 };
    }

    console.log(
      `[Executor] Found ${staleOrders.length} stale LIVE orders to cancel`,
    );

    let cancelled = 0;
    for (const order of staleOrders) {
      if (!order.orderId) {
        console.warn(
          `[Executor] Stale order ${order.id} has no orderId, marking as CANCELLED`,
        );
        await db
          .update(executedTrades)
          .set({ status: "CANCELLED" })
          .where(eq(executedTrades.id, order.id));
        cancelled++;
        continue;
      }

      try {
        // Try to cancel on Polymarket
        const success = await this.client.cancelOrder(order.orderId);

        if (success) {
          console.log(`[Executor] Cancelled stale order ${order.orderId}`);
          await db
            .update(executedTrades)
            .set({ status: "CANCELLED" })
            .where(eq(executedTrades.id, order.id));
          cancelled++;
        } else {
          console.warn(
            `[Executor] Failed to cancel order ${order.orderId}, may already be filled or cancelled`,
          );
          // Check the order status on Polymarket
          // For now, just mark it as cancelled in our DB
          await db
            .update(executedTrades)
            .set({ status: "CANCELLED" })
            .where(eq(executedTrades.id, order.id));
          cancelled++;
        }
      } catch (error) {
        console.error(
          `[Executor] Error cancelling order ${order.orderId}:`,
          error,
        );
        // Still mark as cancelled in our DB to prevent repeated attempts
        await db
          .update(executedTrades)
          .set({ status: "CANCELLED" })
          .where(eq(executedTrades.id, order.id));
        cancelled++;
      }

      // Small delay between cancellations
      await new Promise((r) => setTimeout(r, 500));
    }

    if (cancelled > 0) {
      console.log(
        `[Executor] Cancelled ${cancelled}/${staleOrders.length} stale orders`,
      );
    }

    return { checked: staleOrders.length, cancelled };
  }
}

// Singleton instance
let executorInstance: ExecutorService | null = null;

export function getExecutorService(): ExecutorService {
  if (!executorInstance) {
    executorInstance = new ExecutorService();
  }
  return executorInstance;
}
