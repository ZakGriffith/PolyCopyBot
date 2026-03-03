import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { db } from "../../db/index.js";
import {
  observedTrades,
  executedTrades,
  skippedTrades,
  executionIntents,
  watchedAddresses,
  positions,
  streamTrades,
  streamTraderWatchlist,
  tradeArchive,
} from "../../db/schema.js";
import { eq, desc, and, sql, gte, lte, inArray } from "drizzle-orm";
import { PaginationSchema, TradeFilterSchema } from "../../types/index.js";

const app = new Hono();

/**
 * GET /trades/observed
 * Get all observed trades with filtering and execution status
 */
app.get(
  "/observed",
  zValidator("query", PaginationSchema.merge(TradeFilterSchema)),
  async (c) => {
    try {
      const {
        page,
        limit,
        watchedAddressId,
        marketId,
        side,
        startDate,
        endDate,
        includePaused,
        streamOnly,
      } = c.req.valid("query");
      const offset = (page - 1) * limit;

      // Build conditions
      const conditions = [];
      if (watchedAddressId) {
        conditions.push(eq(observedTrades.watchedAddressId, watchedAddressId));
      }
      if (marketId) {
        conditions.push(eq(observedTrades.marketId, marketId));
      }
      if (side) {
        conditions.push(eq(observedTrades.side, side));
      }
      if (startDate) {
        conditions.push(gte(observedTrades.executedAt, startDate));
      }
      if (endDate) {
        conditions.push(lte(observedTrades.executedAt, endDate));
      }
      if (streamOnly === true) {
        conditions.push(sql`${observedTrades.streamReceivedAt} IS NOT NULL`);
      }
      // Only show observed trades for unpaused wallets if includePaused=false
      if (includePaused === false) {
        conditions.push(eq(watchedAddresses.executionEnabled, true));
      }

      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      // Query observed trades with execution status
      const trades = await db
        .select({
          trade: observedTrades,
          address: {
            id: watchedAddresses.id,
            address: watchedAddresses.address,
            label: watchedAddresses.label,
            proxyWallet: watchedAddresses.proxyWallet,
            executionEnabled: watchedAddresses.executionEnabled,
          },
          // Execution info (for executed trades)
          executed: {
            id: executedTrades.id,
            executedAt: executedTrades.executedAt,
            status: executedTrades.status,
            executionLatencyMs: executedTrades.executionLatencyMs,
            executedPrice: executedTrades.executedPrice,
            executedSize: executedTrades.executedSize,
            requestedSize: executedTrades.requestedSize,
            totalCost: executedTrades.totalCost,
            realizedPnl: executedTrades.realizedPnl,
            slippage: executedTrades.slippage,
          },
          // Skip info (for skipped trades)
          skipped: {
            id: skippedTrades.id,
            reason: skippedTrades.reason,
            createdAt: skippedTrades.createdAt,
            sourcePrice: skippedTrades.sourcePrice,
            currentPrice: skippedTrades.currentPrice,
            priceDeviation: skippedTrades.priceDeviation,
          },
          // Intent info (for pending and all trades)
          intent: {
            id: executionIntents.id,
            status: executionIntents.status,
            createdAt: executionIntents.createdAt,
            priceAtCreation: executionIntents.priceAtCreation,
            scaledSize: executionIntents.scaledSize,
            side: executionIntents.side,
          },
        })
        .from(observedTrades)
        .leftJoin(
          watchedAddresses,
          eq(observedTrades.watchedAddressId, watchedAddresses.id),
        )
        .leftJoin(
          executedTrades,
          eq(observedTrades.id, executedTrades.observedTradeId),
        )
        .leftJoin(
          skippedTrades,
          eq(observedTrades.id, skippedTrades.observedTradeId),
        )
        .leftJoin(
          executionIntents,
          eq(observedTrades.id, executionIntents.observedTradeId),
        )
        .where(whereClause)
        .orderBy(desc(observedTrades.executedAt))
        .limit(limit)
        .offset(offset);

      // Get total count
      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(observedTrades)
        .leftJoin(
          watchedAddresses,
          eq(observedTrades.watchedAddressId, watchedAddresses.id),
        )
        .where(whereClause);

      // Fetch current prices for P/L calculation
      const outcomeIds = [...new Set(trades.map((t) => t.trade.outcomeId))];
      const priceMap = new Map<string, number>();

      // Fetch prices in parallel with a hard timeout so the API stays fast
      const { getPolymarketClient } =
        await import("../../services/polymarket-client.js");
      const polymarket = getPolymarketClient();

      const PRICE_TIMEOUT_MS = 3000;
      const pricePromises = outcomeIds.map(async (outcomeId) => {
        try {
          const price = await polymarket.getPrice(outcomeId);
          if (price !== null) {
            priceMap.set(outcomeId, parseFloat(price));
          }
        } catch {
          // Skip if price fetch fails
        }
      });

      // Race all price fetches against a timeout — return what we have
      await Promise.race([
        Promise.allSettled(pricePromises),
        new Promise((resolve) => setTimeout(resolve, PRICE_TIMEOUT_MS)),
      ]);

      // Enrich trades with current price, P/L, and execution status
      const enrichedTrades = trades.map((t) => {
        const tradePrice = parseFloat(t.trade.price);
        const tradeSize = parseFloat(t.trade.size);
        const currentPrice = priceMap.get(t.trade.outcomeId);

        let estimatedPnl: number | null = null;
        let pnlPercent: number | null = null;

        if (currentPrice !== undefined) {
          if (t.trade.side === "BUY") {
            estimatedPnl = (currentPrice - tradePrice) * tradeSize;
            pnlPercent = ((currentPrice - tradePrice) / tradePrice) * 100;
          } else {
            estimatedPnl = (tradePrice - currentPrice) * tradeSize;
            pnlPercent = ((tradePrice - currentPrice) / tradePrice) * 100;
          }
        }

        // Determine execution status
        let executionStatus:
          | "executed"
          | "skipped"
          | "pending"
          | "failed"
          | "cancelled"
          | "no_action" = "no_action";
        let skipReason: string | null = null;
        let detectionDelayMs: number | null = null;
        let executionDelayMs: number | null = null;

        // Calculate detection delay (whale trade -> our observation)
        // executedAt = whale's trade time, createdAt = when we observed it
        const whaleTradeTime = t.trade.executedAt
          ? new Date(t.trade.executedAt).getTime()
          : null;
        const observedTime = t.trade.createdAt
          ? new Date(t.trade.createdAt).getTime()
          : null;
        if (whaleTradeTime && observedTime) {
          detectionDelayMs = observedTime - whaleTradeTime;
        }

        if (t.executed?.id) {
          executionStatus = "executed";
          // Calculate execution delay (observation -> our execution complete)
          if (observedTime && t.executed.executedAt) {
            const ourExecutionTime = new Date(t.executed.executedAt).getTime();
            executionDelayMs = ourExecutionTime - observedTime;
          }
        } else if (t.skipped?.id) {
          executionStatus = "skipped";
          skipReason = t.skipped.reason;
          // For skipped, show time from observation to skip decision
          if (observedTime && t.skipped.createdAt) {
            const skipTime = new Date(t.skipped.createdAt).getTime();
            executionDelayMs = skipTime - observedTime;
          }
        } else if (
          t.intent?.id &&
          (t.intent.status === "pending" ||
            t.intent.status === "queued" ||
            t.intent.status === "executing")
        ) {
          executionStatus = "pending";
        } else if (t.intent?.id && t.intent.status === "failed") {
          executionStatus = "failed";
        } else if (t.intent?.id && t.intent.status === "cancelled") {
          executionStatus = "cancelled";
        }

        // Price at detection (from execution intent)
        const priceAtDetection = t.intent?.priceAtCreation
          ? parseFloat(t.intent.priceAtCreation)
          : null;

        // Calculate slippage from whale's price to our detection price
        let detectionSlippage: number | null = null;
        if (priceAtDetection !== null && tradePrice > 0) {
          if (t.trade.side === "BUY") {
            // For BUY: positive slippage = price went up (bad for us)
            detectionSlippage =
              ((priceAtDetection - tradePrice) / tradePrice) * 100;
          } else {
            // For SELL: positive slippage = price went down (bad for us)
            detectionSlippage =
              ((tradePrice - priceAtDetection) / tradePrice) * 100;
          }
        }

        // Our executed price (for executed trades)
        const ourExecutedPrice = t.executed?.executedPrice
          ? parseFloat(t.executed.executedPrice)
          : null;

        // Calculate whale vs our executed price difference (for executed trades)
        let whalePriceDiffPct: number | null = null;
        if (ourExecutedPrice !== null && tradePrice > 0) {
          // Simple difference: how much higher/lower was our price vs whale's
          whalePriceDiffPct =
            ((ourExecutedPrice - tradePrice) / tradePrice) * 100;
        }

        // Executed trade details
        const ourExecutedSize = t.executed?.executedSize
          ? parseFloat(t.executed.executedSize)
          : t.executed?.requestedSize
            ? parseFloat(t.executed.requestedSize)
            : null;
        const ourRequestedSize = t.executed?.requestedSize
          ? parseFloat(t.executed.requestedSize)
          : null;
        const totalCost = t.executed?.totalCost
          ? parseFloat(t.executed.totalCost)
          : null;
        const realizedPnl = t.executed?.realizedPnl
          ? parseFloat(t.executed.realizedPnl)
          : null;
        const executionLatencyMs = t.executed?.executionLatencyMs ?? null;
        const executedTradeStatus = t.executed?.status ?? null;

        // Pending intent details
        const scaledSize = t.intent?.scaledSize
          ? parseFloat(t.intent.scaledSize)
          : null;
        const intentCreatedAt = t.intent?.createdAt ?? null;
        const intentStatus = t.intent?.status ?? null;

        // Skip details
        const skipSourcePrice = t.skipped?.sourcePrice
          ? parseFloat(t.skipped.sourcePrice)
          : null;
        const skipCurrentPrice = t.skipped?.currentPrice
          ? parseFloat(t.skipped.currentPrice)
          : null;
        const skipPriceDeviation = t.skipped?.priceDeviation
          ? parseFloat(t.skipped.priceDeviation)
          : null;

        return {
          ...t.trade,
          watchedAddress: t.address,
          currentPrice: currentPrice ?? null,
          estimatedPnl: estimatedPnl !== null ? estimatedPnl.toFixed(2) : null,
          pnlPercent: pnlPercent !== null ? pnlPercent.toFixed(2) : null,
          // Execution status info
          executionStatus,
          skipReason,
          detectionDelayMs,
          executionDelayMs,
          // Price tracking
          priceAtDetection,
          detectionSlippage,
          // For executed trades
          ourExecutedPrice,
          whalePriceDiffPct,
          ourExecutedSize,
          ourRequestedSize,
          totalCost,
          realizedPnl,
          executionLatencyMs,
          executedTradeStatus,
          // For pending trades
          scaledSize,
          intentCreatedAt,
          intentStatus,
          // For skipped trades
          skipSourcePrice,
          skipCurrentPrice,
          skipPriceDeviation,
        };
      });

      return c.json({
        success: true,
        data: enrichedTrades,
        pagination: {
          page,
          limit,
          total: Number(countResult[0]?.count || 0),
        },
      });
    } catch (error) {
      console.error("Error fetching observed trades:", error);
      return c.json({ success: false, error: "Failed to fetch trades" }, 500);
    }
  },
);

/**
 * GET /trades/observed/:id
 * Fetch a single observed trade by ID (used for deep-linking from executed trades).
 */
app.get("/observed/:id", async (c) => {
  try {
    const id = c.req.param("id");

    const result = await db
      .select({
        trade: observedTrades,
        address: {
          id: watchedAddresses.id,
          address: watchedAddresses.address,
          label: watchedAddresses.label,
          proxyWallet: watchedAddresses.proxyWallet,
        },
      })
      .from(observedTrades)
      .leftJoin(
        watchedAddresses,
        eq(observedTrades.watchedAddressId, watchedAddresses.id),
      )
      .where(eq(observedTrades.id, id))
      .limit(1);

    if (!result[0]) {
      return c.json({ success: false, error: "Observed trade not found" }, 404);
    }

    return c.json({
      success: true,
      data: {
        ...result[0].trade,
        watchedAddress: result[0].address,
      },
    });
  } catch (error) {
    console.error("Error fetching observed trade:", error);
    return c.json(
      { success: false, error: "Failed to fetch observed trade" },
      500,
    );
  }
});

/**
 * GET /trades/executed
 * Get all executed trades with filtering
 */
app.get(
  "/executed",
  zValidator("query", PaginationSchema.merge(TradeFilterSchema)),
  async (c) => {
    try {
      const {
        page,
        limit,
        watchedAddressId,
        marketId,
        side,
        startDate,
        endDate,
      } = c.req.valid("query");
      const offset = (page - 1) * limit;

      // Build conditions
      const conditions = [];
      if (watchedAddressId) {
        conditions.push(eq(executedTrades.watchedAddressId, watchedAddressId));
      }
      if (marketId) {
        conditions.push(eq(executedTrades.marketId, marketId));
      }
      if (side) {
        conditions.push(eq(executedTrades.side, side));
      }
      if (startDate) {
        conditions.push(gte(executedTrades.executedAt, startDate));
      }
      if (endDate) {
        conditions.push(lte(executedTrades.executedAt, endDate));
      }

      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      const trades = await db
        .select({
          trade: executedTrades,
          address: {
            id: watchedAddresses.id,
            address: watchedAddresses.address,
            label: watchedAddresses.label,
            proxyWallet: watchedAddresses.proxyWallet,
          },
          position: {
            averageEntryPrice: positions.averageEntryPrice,
            isOpen: positions.isOpen,
          },
          observed: {
            marketSlug: observedTrades.marketSlug,
            marketQuestion: observedTrades.marketQuestion,
            outcomeName: observedTrades.outcomeName,
            createdAt: observedTrades.createdAt,
            executedAt: observedTrades.executedAt,
            streamReceivedAt: observedTrades.streamReceivedAt,
            whalePrice: observedTrades.price,
          },
        })
        .from(executedTrades)
        .leftJoin(
          watchedAddresses,
          eq(executedTrades.watchedAddressId, watchedAddresses.id),
        )
        .leftJoin(
          positions,
          and(
            eq(executedTrades.watchedAddressId, positions.watchedAddressId),
            eq(executedTrades.marketId, positions.marketId),
            eq(executedTrades.outcomeId, positions.outcomeId),
          ),
        )
        .leftJoin(
          observedTrades,
          eq(executedTrades.observedTradeId, observedTrades.id),
        )
        .where(whereClause)
        .orderBy(desc(executedTrades.executedAt))
        .limit(limit)
        .offset(offset);

      // Get total count
      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(executedTrades)
        .where(whereClause);

      return c.json({
        success: true,
        data: trades.map((t) => {
          // Whale trade time (when the whale executed their trade)
          const whaleTradeTime = t.observed?.executedAt
            ? new Date(t.observed.executedAt).getTime()
            : null;
          // Our execution time
          const ourExecutionTime = t.trade.executedAt
            ? new Date(t.trade.executedAt).getTime()
            : null;
          // Total delay from whale trade to our execution
          const totalDelayMs =
            whaleTradeTime && ourExecutionTime
              ? ourExecutionTime - whaleTradeTime
              : null;

          // Whale's price and our price comparison
          const whalePrice = t.observed?.whalePrice
            ? parseFloat(t.observed.whalePrice)
            : null;
          const ourPrice = t.trade.executedPrice
            ? parseFloat(t.trade.executedPrice)
            : null;

          let whalePriceDiff: number | null = null;
          let whalePriceDiffPct: number | null = null;

          if (whalePrice !== null && ourPrice !== null && whalePrice > 0) {
            whalePriceDiff = ourPrice - whalePrice;
            whalePriceDiffPct = ((ourPrice - whalePrice) / whalePrice) * 100;
          }

          return {
            ...t.trade,
            watchedAddress: t.address,
            position: {
              averageEntryPrice: t.position?.averageEntryPrice ?? null,
              isOpen: t.position?.isOpen ?? null,
            },
            market: {
              marketSlug: t.observed?.marketSlug ?? null,
              marketQuestion: t.observed?.marketQuestion ?? null,
              outcomeName: t.observed?.outcomeName ?? null,
            },
            source: t.observed?.streamReceivedAt ? "stream" : "poll",
            // Whale's original trade time
            whaleTradeAt: t.observed?.executedAt ?? null,
            // Total delay: whale trade → our execution complete
            totalDelayMs,
            // Signal→Fill latency: when our watcher observed the trade (observed_trades.created_at)
            // to when we recorded our execution (executed_trades.executed_at).
            signalLatencyMs:
              t.trade.executedAt && t.observed?.createdAt
                ? new Date(t.trade.executedAt).getTime() -
                  new Date(t.observed.createdAt).getTime()
                : null,
            // Whale vs our price comparison
            whalePrice,
            whalePriceDiff,
            whalePriceDiffPct,
          };
        }),
        pagination: {
          page,
          limit,
          total: Number(countResult[0]?.count || 0),
        },
      });
    } catch (error) {
      console.error("Error fetching executed trades:", error);
      return c.json({ success: false, error: "Failed to fetch trades" }, 500);
    }
  },
);

/**
 * GET /trades/skipped
 * Get all skipped trades with filtering
 */
app.get(
  "/skipped",
  zValidator(
    "query",
    PaginationSchema.merge(
      z.object({
        watchedAddressId: z.string().uuid().optional(),
        reason: z.string().optional(),
      }),
    ),
  ),
  async (c) => {
    try {
      const { page, limit, watchedAddressId, reason } = c.req.valid("query");
      const offset = (page - 1) * limit;

      // Build conditions
      const conditions = [];
      if (watchedAddressId) {
        conditions.push(eq(skippedTrades.watchedAddressId, watchedAddressId));
      }
      if (reason) {
        conditions.push(eq(skippedTrades.reason, reason));
      }

      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      const trades = await db
        .select({
          trade: skippedTrades,
          address: {
            id: watchedAddresses.id,
            address: watchedAddresses.address,
            label: watchedAddresses.label,
            proxyWallet: watchedAddresses.proxyWallet,
          },
          observed: {
            marketId: observedTrades.marketId,
            marketSlug: observedTrades.marketSlug,
            marketQuestion: observedTrades.marketQuestion,
            outcomeId: observedTrades.outcomeId,
            outcomeName: observedTrades.outcomeName,
            side: observedTrades.side,
            size: observedTrades.size,
            executedAt: observedTrades.executedAt,
          },
        })
        .from(skippedTrades)
        .leftJoin(
          watchedAddresses,
          eq(skippedTrades.watchedAddressId, watchedAddresses.id),
        )
        .leftJoin(
          observedTrades,
          eq(skippedTrades.observedTradeId, observedTrades.id),
        )
        .where(whereClause)
        .orderBy(desc(skippedTrades.createdAt))
        .limit(limit)
        .offset(offset);

      // Get total count
      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(skippedTrades)
        .where(whereClause);

      // Get skip reason breakdown
      const reasonBreakdown = await db
        .select({
          reason: skippedTrades.reason,
          count: sql<number>`count(*)`,
        })
        .from(skippedTrades)
        .groupBy(skippedTrades.reason);

      return c.json({
        success: true,
        data: trades.map((t) => {
          // Calculate delay from whale trade to skip decision
          const whaleTradeTime = t.observed?.executedAt
            ? new Date(t.observed.executedAt).getTime()
            : null;
          const skipDecisionTime = t.trade.createdAt
            ? new Date(t.trade.createdAt).getTime()
            : null;
          const attemptDelayMs =
            whaleTradeTime && skipDecisionTime
              ? skipDecisionTime - whaleTradeTime
              : null;

          return {
            ...t.trade,
            watchedAddress: t.address,
            observedTrade: t.observed,
            whaleTradeAt: t.observed?.executedAt ?? null,
            attemptDelayMs,
          };
        }),
        pagination: {
          page,
          limit,
          total: Number(countResult[0]?.count || 0),
        },
        reasonBreakdown: reasonBreakdown.reduce(
          (acc, r) => ({ ...acc, [r.reason]: Number(r.count) }),
          {} as Record<string, number>,
        ),
      });
    } catch (error) {
      console.error("Error fetching skipped trades:", error);
      return c.json({ success: false, error: "Failed to fetch trades" }, 500);
    }
  },
);

/**
 * GET /trades/skipped/price-move-report
 * Analyze skipped trades caused by unfavorable price movement.
 */
app.get(
  "/skipped/price-move-report",
  zValidator(
    "query",
    z.object({
      days: z.coerce.number().min(1).max(365).optional().default(7),
      limit: z.coerce.number().min(1).max(2000).optional().default(500),
      watchedAddressId: z.string().uuid().optional(),
    }),
  ),
  async (c) => {
    try {
      const { days, limit, watchedAddressId } = c.req.valid("query");
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

      const conditions = [eq(skippedTrades.reason, "PRICE_MOVED_UNFAVORABLY")];
      conditions.push(gte(skippedTrades.createdAt, since));
      if (watchedAddressId) {
        conditions.push(eq(skippedTrades.watchedAddressId, watchedAddressId));
      }

      const whereClause = and(...conditions);

      const rows = await db
        .select({
          skipped: skippedTrades,
          observed: {
            createdAt: observedTrades.createdAt,
            executedAt: observedTrades.executedAt,
            marketId: observedTrades.marketId,
            marketSlug: observedTrades.marketSlug,
            marketQuestion: observedTrades.marketQuestion,
            outcomeId: observedTrades.outcomeId,
            outcomeName: observedTrades.outcomeName,
            side: observedTrades.side,
            size: observedTrades.size,
          },
          address: {
            id: watchedAddresses.id,
            address: watchedAddresses.address,
            label: watchedAddresses.label,
          },
        })
        .from(skippedTrades)
        .leftJoin(
          observedTrades,
          eq(skippedTrades.observedTradeId, observedTrades.id),
        )
        .leftJoin(
          watchedAddresses,
          eq(skippedTrades.watchedAddressId, watchedAddresses.id),
        )
        .where(whereClause)
        .orderBy(desc(skippedTrades.createdAt))
        .limit(limit);

      const safeNumber = (value: unknown) => {
        const n =
          typeof value === "string" || typeof value === "number"
            ? Number(value)
            : NaN;
        return Number.isFinite(n) ? n : null;
      };

      const withMetrics = rows
        .map((row) => {
          const observedAt = row.observed?.createdAt
            ? new Date(row.observed.createdAt).getTime()
            : null;
          const skippedAt = row.skipped.createdAt
            ? new Date(row.skipped.createdAt).getTime()
            : null;
          const latencyMs =
            observedAt && skippedAt ? skippedAt - observedAt : null;

          const sourcePrice = safeNumber(row.skipped.sourcePrice);
          const currentPrice = safeNumber(row.skipped.currentPrice);
          const deviationPct = safeNumber(row.skipped.priceDeviation);
          const thresholdPct = safeNumber(row.skipped.thresholdAtTime);

          let signedMovePct: number | null = null;
          if (sourcePrice && currentPrice && sourcePrice !== 0) {
            signedMovePct = ((currentPrice - sourcePrice) / sourcePrice) * 100;
          }

          const deviationPerSec =
            latencyMs && deviationPct != null && latencyMs > 0
              ? deviationPct / (latencyMs / 1000)
              : null;

          return {
            skipped: row.skipped,
            observed: row.observed,
            watchedAddress: row.address,
            metrics: {
              latencyMs,
              deviationPct,
              thresholdPct,
              signedMovePct,
              deviationPerSec,
            },
          };
        })
        .filter((row) => row.metrics.latencyMs != null);

      const latencies = withMetrics
        .map((row) => row.metrics.latencyMs!)
        .filter((v) => Number.isFinite(v))
        .sort((a, b) => a - b);

      const deviations = withMetrics
        .map((row) => row.metrics.deviationPct)
        .filter((v): v is number => v != null && Number.isFinite(v))
        .sort((a, b) => a - b);

      const deviationRates = withMetrics
        .map((row) => row.metrics.deviationPerSec)
        .filter((v): v is number => v != null && Number.isFinite(v))
        .sort((a, b) => a - b);

      const percentile = (values: number[], p: number) => {
        if (values.length === 0) return null;
        const idx = Math.min(
          values.length - 1,
          Math.max(0, Math.ceil(p * values.length) - 1),
        );
        return values[idx] ?? null;
      };

      const avg = (values: number[]) =>
        values.length
          ? values.reduce((sum, v) => sum + v, 0) / values.length
          : null;

      const summary = {
        windowDays: days,
        total: withMetrics.length,
        latencyMs: {
          avg: avg(latencies),
          median: percentile(latencies, 0.5),
          p90: percentile(latencies, 0.9),
          p95: percentile(latencies, 0.95),
          min: latencies[0] ?? null,
          max: latencies[latencies.length - 1] ?? null,
        },
        deviationPct: {
          avg: avg(deviations),
          median: percentile(deviations, 0.5),
          p90: percentile(deviations, 0.9),
          p95: percentile(deviations, 0.95),
          max: deviations[deviations.length - 1] ?? null,
        },
        deviationPerSec: {
          avg: avg(deviationRates),
          p90: percentile(deviationRates, 0.9),
          p95: percentile(deviationRates, 0.95),
          max: deviationRates[deviationRates.length - 1] ?? null,
        },
      };

      const fastestMoves = [...withMetrics]
        .filter((row) => row.metrics.deviationPerSec != null)
        .sort(
          (a, b) =>
            (b.metrics.deviationPerSec ?? 0) - (a.metrics.deviationPerSec ?? 0),
        )
        .slice(0, 20);

      const slowestLatency = [...withMetrics]
        .sort((a, b) => (b.metrics.latencyMs ?? 0) - (a.metrics.latencyMs ?? 0))
        .slice(0, 20);

      return c.json({
        success: true,
        data: {
          summary,
          fastestMoves,
          slowestLatency,
        },
      });
    } catch (error) {
      console.error("Error building price-move report:", error);
      return c.json(
        { success: false, error: "Failed to build price-move report" },
        500,
      );
    }
  },
);

/**
 * GET /trades/intents
 * Get execution intents
 */
app.get(
  "/intents",
  zValidator(
    "query",
    PaginationSchema.merge(
      z.object({
        status: z.string().optional(),
      }),
    ),
  ),
  async (c) => {
    try {
      const { page, limit, status } = c.req.valid("query");
      const offset = (page - 1) * limit;

      const conditions = [];
      if (status) {
        conditions.push(eq(executionIntents.status, status));
      }

      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      const intents = await db
        .select()
        .from(executionIntents)
        .where(whereClause)
        .orderBy(desc(executionIntents.createdAt))
        .limit(limit)
        .offset(offset);

      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(executionIntents)
        .where(whereClause);

      return c.json({
        success: true,
        data: intents,
        pagination: {
          page,
          limit,
          total: Number(countResult[0]?.count || 0),
        },
      });
    } catch (error) {
      console.error("Error fetching intents:", error);
      return c.json({ success: false, error: "Failed to fetch intents" }, 500);
    }
  },
);

/**
 * GET /trades/stats
 * Get trade statistics
 */
app.get("/stats", async (c) => {
  try {
    const hourAgo = new Date(Date.now() - 3600000).toISOString();
    const dayAgo = new Date(Date.now() - 86400000).toISOString();

    // Executed trades stats
    const executedHour = await db
      .select({ count: sql<number>`count(*)` })
      .from(executedTrades)
      .where(sql`${executedTrades.createdAt} >= ${hourAgo}::timestamp`);

    const executedDay = await db
      .select({ count: sql<number>`count(*)` })
      .from(executedTrades)
      .where(sql`${executedTrades.createdAt} >= ${dayAgo}::timestamp`);

    const executedTotal = await db
      .select({ count: sql<number>`count(*)` })
      .from(executedTrades);

    // Skipped trades stats
    const skippedHour = await db
      .select({ count: sql<number>`count(*)` })
      .from(skippedTrades)
      .where(sql`${skippedTrades.createdAt} >= ${hourAgo}::timestamp`);

    const skippedDay = await db
      .select({ count: sql<number>`count(*)` })
      .from(skippedTrades)
      .where(sql`${skippedTrades.createdAt} >= ${dayAgo}::timestamp`);

    // Average execution latency
    const avgLatency = await db
      .select({
        avg: sql<number>`avg(${executedTrades.executionLatencyMs})`,
      })
      .from(executedTrades)
      .where(sql`${executedTrades.createdAt} >= ${dayAgo}::timestamp`);

    // Average slippage
    const avgSlippage = await db
      .select({
        avg: sql<string>`avg(${executedTrades.slippage}::numeric)`,
      })
      .from(executedTrades)
      .where(sql`${executedTrades.createdAt} >= ${dayAgo}::timestamp`);

    return c.json({
      success: true,
      data: {
        executed: {
          lastHour: Number(executedHour[0]?.count || 0),
          lastDay: Number(executedDay[0]?.count || 0),
          total: Number(executedTotal[0]?.count || 0),
        },
        skipped: {
          lastHour: Number(skippedHour[0]?.count || 0),
          lastDay: Number(skippedDay[0]?.count || 0),
        },
        performance: {
          avgLatencyMs: Number(avgLatency[0]?.avg || 0).toFixed(2),
          avgSlippagePct: Number(avgSlippage[0]?.avg || 0).toFixed(4),
        },
      },
    });
  } catch (error) {
    console.error("Error fetching trade stats:", error);
    return c.json({ success: false, error: "Failed to fetch stats" }, 500);
  }
});

/**
 * DELETE /trades/pending/:id
 * Cancel a pending/queued execution intent
 */
app.delete("/pending/:id", async (c) => {
  try {
    const id = c.req.param("id");

    // Update intent to cancelled status
    await db
      .update(executionIntents)
      .set({
        status: "cancelled",
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(executionIntents.id, id),
          inArray(executionIntents.status, ["pending", "queued"]),
        ),
      );

    // Try to remove from Redis queue if it exists
    try {
      const { Queue } = await import("bullmq");
      const { config } = await import("../../config/index.js");
      const queue = new Queue("execution", {
        connection: { url: config.redis.url },
      });
      const job = await queue.getJob(id);
      if (job) {
        await job.remove();
      }
      await queue.close();
    } catch (e) {
      // Ignore Redis errors - intent is already cancelled in DB
    }

    return c.json({ success: true, message: "Intent cancelled" });
  } catch (error) {
    console.error("Error cancelling pending intent:", error);
    return c.json({ success: false, error: "Failed to cancel intent" }, 500);
  }
});

/**
 * DELETE /trades/pending/by-observed/:observedTradeId
 * Cancel a pending/queued execution intent by its observed trade ID
 */
app.delete("/pending/by-observed/:observedTradeId", async (c) => {
  try {
    const observedTradeId = c.req.param("observedTradeId");

    // Find the intent by observed trade ID
    const intent = await db
      .select({ id: executionIntents.id })
      .from(executionIntents)
      .where(
        and(
          eq(executionIntents.observedTradeId, observedTradeId),
          inArray(executionIntents.status, ["pending", "queued"]),
        ),
      )
      .limit(1);

    if (!intent[0]) {
      return c.json(
        { success: false, error: "No pending intent found for this trade" },
        404,
      );
    }

    const intentId = intent[0].id;

    // Update intent to cancelled status
    await db
      .update(executionIntents)
      .set({
        status: "cancelled",
        updatedAt: new Date(),
      })
      .where(eq(executionIntents.id, intentId));

    // Try to remove from Redis queue if it exists
    try {
      const { Queue } = await import("bullmq");
      const { config } = await import("../../config/index.js");
      const queue = new Queue("execution", {
        connection: { url: config.redis.url },
      });
      const job = await queue.getJob(intentId);
      if (job) {
        await job.remove();
      }
      await queue.close();
    } catch (e) {
      // Ignore Redis errors - intent is already cancelled in DB
    }

    return c.json({ success: true, message: "Intent cancelled" });
  } catch (error) {
    console.error("Error cancelling pending intent by observed trade:", error);
    return c.json({ success: false, error: "Failed to cancel intent" }, 500);
  }
});

/**
 * POST /trades/pending/clear-all
 * Cancel all pending/queued execution intents
 */
app.post("/pending/clear-all", async (c) => {
  try {
    // Get all pending/queued intents
    const pendingOrQueued = await db
      .select({ id: executionIntents.id })
      .from(executionIntents)
      .where(inArray(executionIntents.status, ["pending", "queued"]));

    // Update all to cancelled
    await db
      .update(executionIntents)
      .set({
        status: "cancelled",
        updatedAt: new Date(),
      })
      .where(inArray(executionIntents.status, ["pending", "queued"]));

    // Try to remove from Redis queue
    try {
      const { Queue } = await import("bullmq");
      const { config } = await import("../../config/index.js");
      const queue = new Queue("execution", {
        connection: { url: config.redis.url },
      });
      for (const intent of pendingOrQueued) {
        const job = await queue.getJob(intent.id);
        if (job) {
          await job.remove();
        }
      }
      await queue.close();
    } catch (e) {
      // Ignore Redis errors
    }

    return c.json({
      success: true,
      message: `Cancelled ${pendingOrQueued.length} pending/queued intents`,
    });
  } catch (error) {
    console.error("Error clearing pending intents:", error);
    return c.json(
      { success: false, error: "Failed to clear pending intents" },
      500,
    );
  }
});

/**
 * GET /trades/pending
 * Get pending/queued/executing execution intents that are in-flight
 */
app.get("/pending", zValidator("query", PaginationSchema), async (c) => {
  try {
    const { page, limit } = c.req.valid("query");
    const offset = (page - 1) * limit;

    const intents = await db
      .select({
        intent: executionIntents,
        address: {
          id: watchedAddresses.id,
          address: watchedAddresses.address,
          label: watchedAddresses.label,
          proxyWallet: watchedAddresses.proxyWallet,
        },
        observed: observedTrades,
      })
      .from(executionIntents)
      .leftJoin(
        watchedAddresses,
        eq(executionIntents.watchedAddressId, watchedAddresses.id),
      )
      .leftJoin(
        observedTrades,
        eq(executionIntents.observedTradeId, observedTrades.id),
      )
      .where(
        inArray(executionIntents.status, ["pending", "queued", "executing"]),
      )
      .orderBy(desc(executionIntents.createdAt))
      .limit(limit)
      .offset(offset);

    // Get total count
    const countResult = await db
      .select({ count: sql<number>`count(*)` })
      .from(executionIntents)
      .where(
        inArray(executionIntents.status, ["pending", "queued", "executing"]),
      );

    return c.json({
      success: true,
      data: intents.map((i) => ({
        ...i.intent,
        watchedAddress: i.address,
        observedTrade: i.observed,
      })),
      pagination: {
        page,
        limit,
        total: Number(countResult[0]?.count || 0),
      },
    });
  } catch (error) {
    console.error("Error fetching pending intents:", error);
    return c.json(
      { success: false, error: "Failed to fetch pending intents" },
      500,
    );
  }
});

/**
 * GET /trades/trader-performance
 * Analyze performance of observed trades by trader (whale performance tracking)
 */
app.get("/trader-performance", async (c) => {
  try {
    // Get recent observed trades with P/L data
    const { getPolymarketClient } =
      await import("../../services/polymarket-client.js");
    const polymarket = getPolymarketClient();

    // Get all observed trades (last 1000)
    const trades = await db
      .select({
        trade: observedTrades,
        address: {
          id: watchedAddresses.id,
          address: watchedAddresses.address,
          label: watchedAddresses.label,
          proxyWallet: watchedAddresses.proxyWallet,
        },
      })
      .from(observedTrades)
      .leftJoin(
        watchedAddresses,
        eq(observedTrades.watchedAddressId, watchedAddresses.id),
      )
      .orderBy(desc(observedTrades.executedAt))
      .limit(1000);

    // Get unique outcome IDs and fetch current prices
    const outcomeIds = [...new Set(trades.map((t) => t.trade.outcomeId))];
    const priceMap = new Map<string, number>();

    {
      const PRICE_TIMEOUT_MS = 3000;
      const pricePromises = outcomeIds.slice(0, 50).map(async (outcomeId) => {
        try {
          const price = await polymarket.getPrice(outcomeId);
          if (price !== null) {
            priceMap.set(outcomeId, parseFloat(price));
          }
        } catch {
          // Skip failed price fetches
        }
      });
      await Promise.race([
        Promise.allSettled(pricePromises),
        new Promise((resolve) => setTimeout(resolve, PRICE_TIMEOUT_MS)),
      ]);
    }

    // Calculate performance per trader
    const traderStats = new Map<
      string,
      {
        address: string;
        label: string | null;
        totalTrades: number;
        tradesWithPrice: number;
        buyTrades: number;
        sellTrades: number;
        buyWins: number;
        sellWins: number;
        totalPnl: number;
        avgPnlPerTrade: number;
      }
    >();

    for (const { trade, address } of trades) {
      const traderId = address?.address || "unknown";
      const currentPrice = priceMap.get(trade.outcomeId);

      let stats = traderStats.get(traderId);
      if (!stats) {
        stats = {
          address: traderId,
          label: address?.label || null,
          totalTrades: 0,
          tradesWithPrice: 0,
          buyTrades: 0,
          sellTrades: 0,
          buyWins: 0,
          sellWins: 0,
          totalPnl: 0,
          avgPnlPerTrade: 0,
        };
        traderStats.set(traderId, stats);
      }

      stats.totalTrades++;

      if (trade.side === "BUY") stats.buyTrades++;
      else stats.sellTrades++;

      if (currentPrice !== undefined) {
        stats.tradesWithPrice++;
        const tradePrice = parseFloat(trade.price);
        const tradeSize = parseFloat(trade.size);

        let pnl = 0;
        if (trade.side === "BUY") {
          pnl = (currentPrice - tradePrice) * tradeSize;
          if (pnl > 0) stats.buyWins++;
        } else {
          pnl = (tradePrice - currentPrice) * tradeSize;
          if (pnl > 0) stats.sellWins++;
        }

        stats.totalPnl += pnl;
      }
    }

    // Calculate averages and format response
    const performance = Array.from(traderStats.values())
      .map((stats) => ({
        ...stats,
        avgPnlPerTrade:
          stats.tradesWithPrice > 0
            ? stats.totalPnl / stats.tradesWithPrice
            : 0,
        buyWinRate:
          stats.buyTrades > 0
            ? (stats.buyWins /
                Math.min(stats.buyTrades, stats.tradesWithPrice)) *
              100
            : 0,
        sellWinRate:
          stats.sellTrades > 0
            ? (stats.sellWins /
                Math.min(stats.sellTrades, stats.tradesWithPrice)) *
              100
            : 0,
        overallWinRate:
          stats.tradesWithPrice > 0
            ? ((stats.buyWins + stats.sellWins) / stats.tradesWithPrice) * 100
            : 0,
      }))
      .sort((a, b) => b.totalPnl - a.totalPnl);

    // Calculate aggregate stats
    const aggregate = {
      totalTraders: performance.length,
      totalTrades: performance.reduce((sum, p) => sum + p.totalTrades, 0),
      totalBuyTrades: performance.reduce((sum, p) => sum + p.buyTrades, 0),
      totalSellTrades: performance.reduce((sum, p) => sum + p.sellTrades, 0),
      overallBuyWinRate:
        (performance.reduce((sum, p) => sum + p.buyWins, 0) /
          Math.max(
            1,
            performance.reduce(
              (sum, p) => sum + Math.min(p.buyTrades, p.tradesWithPrice),
              0,
            ),
          )) *
        100,
      overallSellWinRate:
        (performance.reduce((sum, p) => sum + p.sellWins, 0) /
          Math.max(
            1,
            performance.reduce(
              (sum, p) => sum + Math.min(p.sellTrades, p.tradesWithPrice),
              0,
            ),
          )) *
        100,
      totalPnl: performance.reduce((sum, p) => sum + p.totalPnl, 0),
    };

    return c.json({
      success: true,
      data: {
        aggregate,
        traders: performance,
        pricesChecked: priceMap.size,
        note: "Win rates based on trades where current price is available. P/L is estimated based on current prices.",
      },
    });
  } catch (error) {
    console.error("Error calculating trader performance:", error);
    return c.json(
      { success: false, error: "Failed to calculate trader performance" },
      500,
    );
  }
});

/**
 * GET /trades/stream/trader-performance
 * Analyze performance of stream trades by trader (only when address present).
 */
app.get(
  "/stream/trader-performance",
  zValidator(
    "query",
    z.object({
      days: z.coerce.number().min(1).max(365).optional().default(7),
      limit: z.coerce.number().min(1).max(5000).optional().default(2000),
      minTrades: z.coerce.number().min(1).max(500).optional().default(5),
      maxAssets: z.coerce.number().min(1).max(500).optional().default(100),
    }),
  ),
  async (c) => {
    try {
      const { days, limit, minTrades, maxAssets } = c.req.valid("query");
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

      const rows = await db
        .select()
        .from(streamTrades)
        .where(gte(streamTrades.executedAt, since))
        .orderBy(desc(streamTrades.executedAt))
        .limit(limit);

      if (rows.length === 0) {
        return c.json({
          success: true,
          data: {
            windowDays: days,
            traders: [],
            aggregate: {
              totalTraders: 0,
              totalTrades: 0,
            },
            pricesChecked: 0,
          },
        });
      }

      const uniqueAssets = [...new Set(rows.map((row) => row.assetId))].slice(
        0,
        maxAssets,
      );
      const priceMap = new Map<string, number>();
      const { getPolymarketClient } =
        await import("../../services/polymarket-client.js");
      const polymarket = getPolymarketClient();

      {
        const PRICE_TIMEOUT_MS = 3000;
        const pricePromises = uniqueAssets.map(async (assetId) => {
          try {
            const price = await polymarket.getPrice(assetId);
            if (price !== null) {
              priceMap.set(assetId, Number(price));
            }
          } catch {
            // Ignore price fetch failures for this asset
          }
        });
        await Promise.race([
          Promise.allSettled(pricePromises),
          new Promise((resolve) => setTimeout(resolve, PRICE_TIMEOUT_MS)),
        ]);
      }

      const traderStats = new Map<
        string,
        {
          trader: string;
          totalTrades: number;
          tradesWithPrice: number;
          buyTrades: number;
          sellTrades: number;
          buyWins: number;
          sellWins: number;
          totalPnl: number;
          avgPnlPerTrade: number;
          firstSeenAt: string;
          lastSeenAt: string;
        }
      >();

      for (const row of rows) {
        const trader = row.trader;
        const currentPrice = priceMap.get(row.assetId);

        let stats = traderStats.get(trader);
        if (!stats) {
          stats = {
            trader,
            totalTrades: 0,
            tradesWithPrice: 0,
            buyTrades: 0,
            sellTrades: 0,
            buyWins: 0,
            sellWins: 0,
            totalPnl: 0,
            avgPnlPerTrade: 0,
            firstSeenAt: row.executedAt.toISOString(),
            lastSeenAt: row.executedAt.toISOString(),
          };
          traderStats.set(trader, stats);
        }

        stats.totalTrades += 1;
        const executedAtIso = row.executedAt.toISOString();
        const executedAtMs = row.executedAt.getTime();
        if (executedAtMs > new Date(stats.lastSeenAt).getTime()) {
          stats.lastSeenAt = executedAtIso;
        }
        if (executedAtMs < new Date(stats.firstSeenAt).getTime()) {
          stats.firstSeenAt = executedAtIso;
        }

        if (row.side === "BUY") stats.buyTrades += 1;
        if (row.side === "SELL") stats.sellTrades += 1;

        if (currentPrice !== undefined) {
          stats.tradesWithPrice += 1;
          const tradePrice = Number(row.price);
          const tradeSize = Number(row.size);
          const pnl =
            row.side === "BUY"
              ? (currentPrice - tradePrice) * tradeSize
              : (tradePrice - currentPrice) * tradeSize;

          stats.totalPnl += pnl;
          if (row.side === "BUY" && pnl > 0) stats.buyWins += 1;
          if (row.side === "SELL" && pnl > 0) stats.sellWins += 1;
        }
      }

      const traders = Array.from(traderStats.values())
        .filter((t) => t.totalTrades >= minTrades)
        .map((t) => ({
          ...t,
          avgPnlPerTrade: t.tradesWithPrice
            ? t.totalPnl / t.tradesWithPrice
            : 0,
          buyWinRate: t.buyTrades
            ? (t.buyWins / Math.min(t.buyTrades, t.tradesWithPrice)) * 100
            : 0,
          sellWinRate: t.sellTrades
            ? (t.sellWins / Math.min(t.sellTrades, t.tradesWithPrice)) * 100
            : 0,
          overallWinRate: t.tradesWithPrice
            ? ((t.buyWins + t.sellWins) / t.tradesWithPrice) * 100
            : 0,
        }))
        .sort((a, b) => b.totalPnl - a.totalPnl);

      return c.json({
        success: true,
        data: {
          windowDays: days,
          traders,
          aggregate: {
            totalTraders: traders.length,
            totalTrades: rows.length,
          },
          pricesChecked: priceMap.size,
          note: "P/L uses current price vs trade price; stream trades only include events with trader address.",
        },
      });
    } catch (error) {
      console.error("Error calculating stream trader performance:", error);
      return c.json(
        {
          success: false,
          error: "Failed to calculate stream trader performance",
        },
        500,
      );
    }
  },
);

/**
 * GET /trades/stream/watchlist
 * List watchlisted stream traders.
 */
app.get("/stream/watchlist", async (c) => {
  try {
    const rows = await db
      .select()
      .from(streamTraderWatchlist)
      .orderBy(desc(streamTraderWatchlist.createdAt));
    return c.json({ success: true, data: rows });
  } catch (error) {
    console.error("Error fetching stream watchlist:", error);
    return c.json({ success: false, error: "Failed to fetch watchlist" }, 500);
  }
});

/**
 * POST /trades/stream/watchlist
 * Add a trader to the watchlist.
 */
app.post(
  "/stream/watchlist",
  zValidator(
    "json",
    z.object({
      trader: z.string().min(3).max(66),
      label: z.string().max(255).optional(),
    }),
  ),
  async (c) => {
    try {
      const { trader, label } = c.req.valid("json");
      const normalized = trader.toLowerCase();
      if (!normalized.startsWith("0x")) {
        return c.json(
          { success: false, error: "Trader must be a wallet address" },
          400,
        );
      }
      const [row] = await db
        .insert(streamTraderWatchlist)
        .values({ trader: normalized, label: label ?? null })
        .onConflictDoNothing()
        .returning();
      return c.json({ success: true, data: row ?? null });
    } catch (error) {
      console.error("Error adding stream watchlist trader:", error);
      return c.json(
        { success: false, error: "Failed to add watchlist trader" },
        500,
      );
    }
  },
);

/**
 * DELETE /trades/stream/watchlist/:trader
 * Remove a trader from the watchlist.
 */
app.delete("/stream/watchlist/:trader", async (c) => {
  try {
    const trader = c.req.param("trader").toLowerCase();
    await db
      .delete(streamTraderWatchlist)
      .where(eq(streamTraderWatchlist.trader, trader));
    return c.json({ success: true });
  } catch (error) {
    console.error("Error removing stream watchlist trader:", error);
    return c.json(
      { success: false, error: "Failed to remove watchlist trader" },
      500,
    );
  }
});

/**
 * GET /trades/stream/watchlist/performance
 * P/L over time for watchlisted stream traders.
 */
app.get(
  "/stream/watchlist/performance",
  zValidator(
    "query",
    z.object({
      days: z.coerce.number().min(1).max(365).optional().default(7),
      maxAssets: z.coerce.number().min(1).max(500).optional().default(150),
    }),
  ),
  async (c) => {
    try {
      const { days, maxAssets } = c.req.valid("query");
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const watchlist = await db.select().from(streamTraderWatchlist);

      if (watchlist.length === 0) {
        return c.json({
          success: true,
          data: { windowDays: days, traders: [], pricesChecked: 0 },
        });
      }

      const traderSet = new Set(watchlist.map((w) => w.trader.toLowerCase()));
      const trades = await db
        .select()
        .from(streamTrades)
        .where(
          and(
            gte(streamTrades.executedAt, since),
            inArray(streamTrades.trader, Array.from(traderSet)),
          ),
        )
        .orderBy(desc(streamTrades.executedAt));

      const uniqueAssets = [...new Set(trades.map((row) => row.assetId))].slice(
        0,
        maxAssets,
      );
      const priceMap = new Map<string, number>();
      const { getPolymarketClient } =
        await import("../../services/polymarket-client.js");
      const polymarket = getPolymarketClient();

      {
        const PRICE_TIMEOUT_MS = 3000;
        const pricePromises = uniqueAssets.map(async (assetId) => {
          try {
            const price = await polymarket.getPrice(assetId);
            if (price !== null) {
              priceMap.set(assetId, Number(price));
            }
          } catch {
            // Ignore price fetch failures for this asset
          }
        });
        await Promise.race([
          Promise.allSettled(pricePromises),
          new Promise((resolve) => setTimeout(resolve, PRICE_TIMEOUT_MS)),
        ]);
      }

      const seriesByTrader = new Map<
        string,
        Map<
          string,
          { date: string; pnl: number; trades: number; tradesWithPrice: number }
        >
      >();

      for (const row of trades) {
        const currentPrice = priceMap.get(row.assetId);
        const dateKey = row.executedAt.toISOString().slice(0, 10);
        const trader = row.trader.toLowerCase();

        if (!seriesByTrader.has(trader)) {
          seriesByTrader.set(trader, new Map());
        }
        const traderSeries = seriesByTrader.get(trader)!;
        if (!traderSeries.has(dateKey)) {
          traderSeries.set(dateKey, {
            date: dateKey,
            pnl: 0,
            trades: 0,
            tradesWithPrice: 0,
          });
        }
        const bucket = traderSeries.get(dateKey)!;
        bucket.trades += 1;

        if (currentPrice !== undefined) {
          const tradePrice = Number(row.price);
          const tradeSize = Number(row.size);
          const pnl =
            row.side === "BUY"
              ? (currentPrice - tradePrice) * tradeSize
              : (tradePrice - currentPrice) * tradeSize;
          bucket.pnl += pnl;
          bucket.tradesWithPrice += 1;
        }
      }

      const traders = watchlist.map((w) => {
        const seriesMap =
          seriesByTrader.get(w.trader.toLowerCase()) || new Map();
        const series = Array.from(seriesMap.values()).sort((a, b) =>
          a.date.localeCompare(b.date),
        );
        return { trader: w.trader, label: w.label, series };
      });

      return c.json({
        success: true,
        data: { windowDays: days, traders, pricesChecked: priceMap.size },
      });
    } catch (error) {
      console.error("Error building stream watchlist performance:", error);
      return c.json(
        { success: false, error: "Failed to build watchlist performance" },
        500,
      );
    }
  },
);

/**
 * GET /trades/export/csv
 * Export comprehensive trade data as CSV.
 * Includes all observed trades (current + archived) and what the bot did with each.
 */
app.get(
  "/export/csv",
  zValidator(
    "query",
    z.object({
      days: z.coerce.number().min(1).max(365).optional().default(30),
      watchedAddressId: z.string().uuid().optional(),
      includeArchive: z
        .string()
        .optional()
        .transform((v) => v !== "false")
        .default("true"),
    }),
  ),
  async (c) => {
    try {
      const { days, watchedAddressId, includeArchive } = c.req.valid("query");
      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

      // Get system settings for dry run status
      const { getSystemService } = await import("../../services/system.js");
      const settings = await getSystemService().getSettings();
      const isDryRun = settings.dryRunMode;

      // Helper to safely format dates
      const formatDate = (d: Date | string | null | undefined): string => {
        if (!d) return "";
        try {
          if (d instanceof Date) return d.toISOString();
          return new Date(d).toISOString();
        } catch {
          return String(d);
        }
      };

      // Escape and format values for CSV
      const escapeCSV = (val: unknown): string => {
        if (val === null || val === undefined) return "";
        const str = String(val);
        if (str.includes(",") || str.includes('"') || str.includes("\n")) {
          return `"${str.replace(/"/g, '""')}"`;
        }
        return str;
      };

      // CSV header row (added Session_ID and Is_Archived columns)
      const headers = [
        // Archive Info
        "Is_Archived",
        "Session_ID",
        // Mode
        "Mode",
        // Observed Trade Info
        "Observed_ID",
        "Whale_Trade_Time",
        "Bot_Recorded_At",
        "Bot_Decision_At",
        "Detection_Delay_Ms",
        "Decision_Delay_Ms",
        "Total_Delay_Ms",
        "Source_Trade_ID",
        "Watched_Address",
        "Watched_Label",
        "Wallet_Execution_Enabled",
        "Market_ID",
        "Market_Slug",
        "Market_Question",
        "Outcome_ID",
        "Outcome_Name",
        "Observed_Side",
        "Observed_Price",
        "Observed_Size",
        "Observed_Total_Value",
        "Stream_Received_At",
        "Detection_Source",
        // Bot Action
        "Bot_Action",
        "Skip_Reason",
        "Skip_Details",
        // Executed Trade Info (if applicable)
        "Executed_ID",
        "Executed_Time",
        "Order_ID",
        "Executed_Side",
        "Requested_Price",
        "Executed_Price",
        "Price_Diff_Absolute",
        "Price_Diff_Percent",
        "Requested_Size",
        "Executed_Size",
        "Fill_Rate_Percent",
        "Slippage_Percent",
        "Total_Cost",
        "Fees",
        "Realized_PnL",
        "Execution_Status",
        "Execution_Latency_Ms",
        // Detection Price Info
        "Price_At_Detection",
        "Detection_Slippage_Pct",
        "Whale_Our_Price_Diff_Pct",
        // Skip Trade Extra Info (if applicable)
        "Skip_Source_Price",
        "Skip_Current_Price",
        "Skip_Price_Deviation",
        "Skip_Threshold_At_Time",
      ];

      // Build CSV rows
      const rows: string[][] = [headers];

      // =========================================================================
      // PART 1: Current (non-archived) trades
      // =========================================================================

      // Build where clause for observed trades
      const whereClause = watchedAddressId
        ? and(
            gte(observedTrades.createdAt, since),
            eq(observedTrades.watchedAddressId, watchedAddressId),
          )
        : gte(observedTrades.createdAt, since);

      // Fetch all observed trades with their related executed/skipped trades
      const observed = await db
        .select({
          observed: observedTrades,
          address: {
            id: watchedAddresses.id,
            address: watchedAddresses.address,
            label: watchedAddresses.label,
            proxyWallet: watchedAddresses.proxyWallet,
            executionEnabled: watchedAddresses.executionEnabled,
          },
        })
        .from(observedTrades)
        .leftJoin(
          watchedAddresses,
          eq(observedTrades.watchedAddressId, watchedAddresses.id),
        )
        .where(whereClause)
        .orderBy(desc(observedTrades.executedAt));

      // Fetch executed trades for these observed trades
      const observedIds = observed.map((o) => o.observed.id);

      const executed =
        observedIds.length > 0
          ? await db
              .select()
              .from(executedTrades)
              .where(inArray(executedTrades.observedTradeId, observedIds))
          : [];

      // Fetch skipped trades for these observed trades
      const skipped =
        observedIds.length > 0
          ? await db
              .select()
              .from(skippedTrades)
              .where(inArray(skippedTrades.observedTradeId, observedIds))
          : [];

      // Fetch execution intents to get priceAtCreation (price at detection)
      const intents =
        observedIds.length > 0
          ? await db
              .select({
                observedTradeId: executionIntents.observedTradeId,
                priceAtCreation: executionIntents.priceAtCreation,
              })
              .from(executionIntents)
              .where(inArray(executionIntents.observedTradeId, observedIds))
          : [];

      // Create lookup maps
      const executedMap = new Map(executed.map((e) => [e.observedTradeId, e]));
      const skippedMap = new Map(skipped.map((s) => [s.observedTradeId, s]));
      const intentMap = new Map(intents.map((i) => [i.observedTradeId, i]));

      for (const { observed: obs, address } of observed) {
        const exec = executedMap.get(obs.id);
        const skip = skippedMap.get(obs.id);
        const intent = intentMap.get(obs.id);

        let botAction = "NO_ACTION";
        if (exec) botAction = "EXECUTED";
        else if (skip) botAction = "SKIPPED";

        // Determine detection source
        const detectionSource = obs.streamReceivedAt ? "STREAM" : "POLL";

        // Calculate price differences if executed
        let priceDiffAbsolute = "";
        let priceDiffPercent = "";
        let fillRatePercent = "";
        let whaleOurPriceDiffPct = "";

        const whalePrice = parseFloat(String(obs.price));

        if (exec && exec.executedPrice) {
          const obsPrice = whalePrice;
          const execPrice = parseFloat(String(exec.executedPrice));
          const reqSize = parseFloat(String(exec.requestedSize));
          const execSize = exec.executedSize
            ? parseFloat(String(exec.executedSize))
            : reqSize;

          priceDiffAbsolute = (execPrice - obsPrice).toFixed(8);
          priceDiffPercent =
            obsPrice > 0
              ? (((execPrice - obsPrice) / obsPrice) * 100).toFixed(4)
              : "";
          fillRatePercent =
            reqSize > 0 ? ((execSize / reqSize) * 100).toFixed(2) : "";
          
          // Whale vs our executed price difference
          whaleOurPriceDiffPct = whalePrice > 0
            ? (((execPrice - whalePrice) / whalePrice) * 100).toFixed(4)
            : "";
        }

        // Price at detection (from execution intent)
        const priceAtDetection = intent?.priceAtCreation
          ? parseFloat(String(intent.priceAtCreation))
          : skip?.currentPrice
            ? parseFloat(String(skip.currentPrice))
            : null;

        // Detection slippage (from whale's price to detection price)
        let detectionSlippagePct = "";
        if (priceAtDetection !== null && whalePrice > 0) {
          if (obs.side === "BUY") {
            // For BUY: positive slippage = price went up (bad for us)
            detectionSlippagePct = (((priceAtDetection - whalePrice) / whalePrice) * 100).toFixed(4);
          } else {
            // For SELL: positive slippage = price went down (bad for us)
            detectionSlippagePct = (((whalePrice - priceAtDetection) / whalePrice) * 100).toFixed(4);
          }
        }

        // Determine mode from orderId pattern for executed trades
        let mode = isDryRun ? "DRY_RUN" : "LIVE";
        if (exec && exec.orderId) {
          if (exec.orderId.startsWith("dry-run-")) {
            mode = "DRY_RUN";
          } else {
            mode = "LIVE";
          }
        }

        // Calculate timing delays
        const whaleTradeTime = obs.executedAt
          ? new Date(obs.executedAt).getTime()
          : null;
        const botRecordedAt = obs.createdAt
          ? new Date(obs.createdAt).getTime()
          : null;
        const botDecisionAt = exec?.createdAt
          ? new Date(exec.createdAt).getTime()
          : skip?.createdAt
            ? new Date(skip.createdAt).getTime()
            : null;

        const detectionDelayMs =
          whaleTradeTime && botRecordedAt
            ? botRecordedAt - whaleTradeTime
            : null;
        const decisionDelayMs =
          botRecordedAt && botDecisionAt ? botDecisionAt - botRecordedAt : null;
        const totalDelayMs =
          whaleTradeTime && botDecisionAt
            ? botDecisionAt - whaleTradeTime
            : null;

        const row = [
          // Archive Info
          "false", // Is_Archived
          "", // Session_ID (current session has no ID)
          // Mode
          mode,
          // Observed Trade Info
          escapeCSV(obs.id),
          escapeCSV(formatDate(obs.executedAt)),
          escapeCSV(formatDate(obs.createdAt)),
          escapeCSV(botDecisionAt ? formatDate(new Date(botDecisionAt)) : ""),
          escapeCSV(detectionDelayMs ?? ""),
          escapeCSV(decisionDelayMs ?? ""),
          escapeCSV(totalDelayMs ?? ""),
          escapeCSV(obs.sourceTradeId),
          escapeCSV(address?.address),
          escapeCSV(address?.label),
          escapeCSV(address?.executionEnabled),
          escapeCSV(obs.marketId),
          escapeCSV(obs.marketSlug),
          escapeCSV(obs.marketQuestion),
          escapeCSV(obs.outcomeId),
          escapeCSV(obs.outcomeName),
          escapeCSV(obs.side),
          escapeCSV(obs.price),
          escapeCSV(obs.size),
          escapeCSV(obs.totalValue),
          escapeCSV(formatDate(obs.streamReceivedAt)),
          escapeCSV(detectionSource),
          // Bot Action
          escapeCSV(botAction),
          escapeCSV(skip?.reason ?? ""),
          escapeCSV(skip?.details ? JSON.stringify(skip.details) : ""),
          // Executed Trade Info
          escapeCSV(exec?.id ?? ""),
          escapeCSV(exec?.executedAt ? formatDate(exec.executedAt) : ""),
          escapeCSV(exec?.orderId ?? ""),
          escapeCSV(exec?.side ?? ""),
          escapeCSV(exec?.requestedPrice ?? ""),
          escapeCSV(exec?.executedPrice ?? ""),
          escapeCSV(priceDiffAbsolute),
          escapeCSV(priceDiffPercent),
          escapeCSV(exec?.requestedSize ?? ""),
          escapeCSV(exec?.executedSize ?? ""),
          escapeCSV(fillRatePercent),
          escapeCSV(exec?.slippage ?? ""),
          escapeCSV(exec?.totalCost ?? ""),
          escapeCSV(exec?.fees ?? ""),
          escapeCSV(exec?.realizedPnl ?? ""),
          escapeCSV(exec?.status ?? ""),
          escapeCSV(exec?.executionLatencyMs ?? ""),
          // Detection Price Info
          escapeCSV(priceAtDetection ?? ""),
          escapeCSV(detectionSlippagePct),
          escapeCSV(whaleOurPriceDiffPct),
          // Skip Trade Extra Info
          escapeCSV(skip?.sourcePrice ?? ""),
          escapeCSV(skip?.currentPrice ?? ""),
          escapeCSV(skip?.priceDeviation ?? ""),
          escapeCSV(skip?.thresholdAtTime ?? ""),
        ];

        rows.push(row);
      }

      // =========================================================================
      // PART 2: Archived trades (if requested)
      // =========================================================================
      if (includeArchive) {
        try {
          // If filtering by watchedAddressId, first get the address string
          let addressFilter: string | null = null;
          if (watchedAddressId) {
            const addrResult = await db
              .select({ address: watchedAddresses.address })
              .from(watchedAddresses)
              .where(eq(watchedAddresses.id, watchedAddressId))
              .limit(1);
            if (addrResult.length > 0 && addrResult[0]) {
              addressFilter = addrResult[0].address;
            }
          }

          // Build where clause for archived trades
          const archiveWhereClause = addressFilter
            ? and(
                gte(tradeArchive.observedAt, since),
                eq(tradeArchive.watchedAddress, addressFilter),
              )
            : gte(tradeArchive.observedAt, since);

          const archivedTrades = await db
            .select()
            .from(tradeArchive)
            .where(archiveWhereClause)
            .orderBy(desc(tradeArchive.observedAt));

          for (const arch of archivedTrades) {
            // For archived trades, timing info may be limited
            // botRecordedAt and botDecisionAt were added later, so older archives won't have them
            const archBotRecordedAt = (arch as any).botRecordedAt;
            const archBotDecisionAt = (arch as any).botDecisionAt;

            const archWhaleTime = arch.observedAt
              ? new Date(arch.observedAt).getTime()
              : null;
            const archRecordedTime = archBotRecordedAt
              ? new Date(archBotRecordedAt).getTime()
              : null;
            const archDecisionTime = archBotDecisionAt
              ? new Date(archBotDecisionAt).getTime()
              : null;

            const archDetectionDelay =
              archWhaleTime && archRecordedTime
                ? archRecordedTime - archWhaleTime
                : null;
            const archDecisionDelay =
              archRecordedTime && archDecisionTime
                ? archDecisionTime - archRecordedTime
                : null;
            const archTotalDelay =
              archWhaleTime && archDecisionTime
                ? archDecisionTime - archWhaleTime
                : null;

            const row = [
              // Archive Info
              "true", // Is_Archived
              escapeCSV(arch.sessionId), // Session_ID
              // Mode
              escapeCSV(arch.mode),
              // Observed Trade Info
              escapeCSV(arch.observedTradeId),
              escapeCSV(formatDate(arch.observedAt)),
              escapeCSV(archBotRecordedAt ? formatDate(archBotRecordedAt) : ""),
              escapeCSV(archBotDecisionAt ? formatDate(archBotDecisionAt) : ""),
              escapeCSV(archDetectionDelay ?? ""),
              escapeCSV(archDecisionDelay ?? ""),
              escapeCSV(archTotalDelay ?? ""),
              escapeCSV(arch.sourceTradeId),
              escapeCSV(arch.watchedAddress),
              escapeCSV(arch.watchedAddressLabel),
              "", // Wallet_Execution_Enabled (not stored in archive)
              escapeCSV(arch.marketId),
              escapeCSV(arch.marketSlug),
              escapeCSV(arch.marketQuestion),
              escapeCSV(arch.outcomeId),
              escapeCSV(arch.outcomeName),
              escapeCSV(arch.observedSide),
              escapeCSV(arch.observedPrice),
              escapeCSV(arch.observedSize),
              escapeCSV(arch.observedTotalValue),
              escapeCSV(formatDate(arch.streamReceivedAt)),
              escapeCSV(arch.detectionSource),
              // Bot Action
              escapeCSV(arch.botAction),
              escapeCSV(arch.skipReason ?? ""),
              escapeCSV(
                arch.skipDetails ? JSON.stringify(arch.skipDetails) : "",
              ),
              // Executed Trade Info
              escapeCSV(arch.executedTradeId ?? ""),
              escapeCSV(arch.executedAt ? formatDate(arch.executedAt) : ""),
              escapeCSV(arch.orderId ?? ""),
              escapeCSV(arch.executedSide ?? ""),
              escapeCSV(arch.requestedPrice ?? ""),
              escapeCSV(arch.executedPrice ?? ""),
              escapeCSV(arch.priceDiffAbsolute ?? ""),
              escapeCSV(arch.priceDiffPercent ?? ""),
              escapeCSV(arch.requestedSize ?? ""),
              escapeCSV(arch.executedSize ?? ""),
              escapeCSV(arch.fillRatePercent ?? ""),
              escapeCSV(arch.slippage ?? ""),
              escapeCSV(arch.totalCost ?? ""),
              escapeCSV(arch.fees ?? ""),
              escapeCSV(arch.realizedPnl ?? ""),
              escapeCSV(arch.executionStatus ?? ""),
              escapeCSV(arch.executionLatencyMs ?? ""),
              // Detection Price Info (calculate from available archive data)
              escapeCSV(arch.skipCurrentPrice ?? ""), // Price_At_Detection - use skip current price as fallback
              escapeCSV(""), // Detection_Slippage_Pct - not available in archive
              escapeCSV(arch.priceDiffPercent ?? ""), // Whale_Our_Price_Diff_Pct - use existing price diff
              // Skip Trade Extra Info
              escapeCSV(arch.skipSourcePrice ?? ""),
              escapeCSV(arch.skipCurrentPrice ?? ""),
              escapeCSV(arch.skipPriceDeviation ?? ""),
              escapeCSV(arch.skipThreshold ?? ""),
            ];

            rows.push(row);
          }
        } catch (archiveError) {
          // Log but don't fail - archive might not exist or be empty
          console.warn(
            "Warning: Could not fetch archived trades:",
            archiveError,
          );
        }
      }

      // Convert to CSV string
      const csvContent = rows.map((row) => row.join(",")).join("\n");

      // Return as downloadable CSV using Hono's response
      const filename = `polybot_trades_export_${new Date().toISOString().slice(0, 10)}.csv`;

      c.header("Content-Type", "text/csv; charset=utf-8");
      c.header("Content-Disposition", `attachment; filename="${filename}"`);
      return c.body(csvContent);
    } catch (error) {
      console.error("Error exporting trades CSV:", error);
      return c.json({ success: false, error: "Failed to export trades" }, 500);
    }
  },
);

export default app;
