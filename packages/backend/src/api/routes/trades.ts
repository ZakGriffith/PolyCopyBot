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
} from "../../db/schema.js";
import { eq, desc, and, sql, gte, lte, inArray } from "drizzle-orm";
import { PaginationSchema, TradeFilterSchema } from "../../types/index.js";

const app = new Hono();

/**
 * GET /trades/observed
 * Get all observed trades with filtering
 */
app.get(
  "/observed",
  zValidator("query", PaginationSchema.merge(TradeFilterSchema)),
  async (c) => {
    try {
      const { page, limit, watchedAddressId, marketId, side, startDate, endDate, includePaused } =
        c.req.valid("query");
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
      // Only show observed trades for unpaused wallets if includePaused=false
      if (includePaused === false) {
        conditions.push(eq(watchedAddresses.executionEnabled, true));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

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
        })
        .from(observedTrades)
        .leftJoin(
          watchedAddresses,
          eq(observedTrades.watchedAddressId, watchedAddresses.id)
        )
        .where(whereClause)
        .orderBy(desc(observedTrades.executedAt))
        .limit(limit)
        .offset(offset);

      // Get total count
      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(observedTrades)
        .leftJoin(watchedAddresses, eq(observedTrades.watchedAddressId, watchedAddresses.id))
        .where(whereClause);

      // Fetch current prices for P/L calculation
      const outcomeIds = [...new Set(trades.map(t => t.trade.outcomeId))];
      const priceMap = new Map<string, number>();
      
      // Batch fetch prices (with error handling for each)
      const { getPolymarketClient } = await import("../../services/polymarket-client.js");
      const polymarket = getPolymarketClient();
      
      for (const outcomeId of outcomeIds) {
        try {
          const price = await polymarket.getPrice(outcomeId);
          if (price !== null) {
            priceMap.set(outcomeId, parseFloat(price));
          }
        } catch {
          // Skip if price fetch fails
        }
      }

      // Enrich trades with current price and estimated P/L
      const enrichedTrades = trades.map((t) => {
        const tradePrice = parseFloat(t.trade.price);
        const tradeSize = parseFloat(t.trade.size);
        const currentPrice = priceMap.get(t.trade.outcomeId);
        
        let estimatedPnl: number | null = null;
        let pnlPercent: number | null = null;
        
        if (currentPrice !== undefined) {
          if (t.trade.side === "BUY") {
            // For BUY: profit if current price > buy price
            estimatedPnl = (currentPrice - tradePrice) * tradeSize;
            pnlPercent = ((currentPrice - tradePrice) / tradePrice) * 100;
          } else {
            // For SELL: profit if they sold higher than current price
            estimatedPnl = (tradePrice - currentPrice) * tradeSize;
            pnlPercent = ((tradePrice - currentPrice) / tradePrice) * 100;
          }
        }
        
        return {
          ...t.trade,
          watchedAddress: t.address,
          currentPrice: currentPrice ?? null,
          estimatedPnl: estimatedPnl !== null ? estimatedPnl.toFixed(2) : null,
          pnlPercent: pnlPercent !== null ? pnlPercent.toFixed(2) : null,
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
      return c.json(
        { success: false, error: "Failed to fetch trades" },
        500
      );
    }
  }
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
      .leftJoin(watchedAddresses, eq(observedTrades.watchedAddressId, watchedAddresses.id))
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
    return c.json({ success: false, error: "Failed to fetch observed trade" }, 500);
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
      const { page, limit, watchedAddressId, marketId, side, startDate, endDate } =
        c.req.valid("query");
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

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

      const trades = await db
        .select({
          trade: executedTrades,
          address: {
            id: watchedAddresses.id,
            address: watchedAddresses.address,
            label: watchedAddresses.label,
            proxyWallet: watchedAddresses.proxyWallet,
          },
          observed: {
            marketSlug: observedTrades.marketSlug,
            marketQuestion: observedTrades.marketQuestion,
            outcomeName: observedTrades.outcomeName,
            createdAt: observedTrades.createdAt,
          },
        })
        .from(executedTrades)
        .leftJoin(
          watchedAddresses,
          eq(executedTrades.watchedAddressId, watchedAddresses.id)
        )
        .leftJoin(
          observedTrades,
          eq(executedTrades.observedTradeId, observedTrades.id)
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
        data: trades.map((t) => ({
          ...t.trade,
          watchedAddress: t.address,
          market: {
            marketSlug: t.observed?.marketSlug ?? null,
            marketQuestion: t.observed?.marketQuestion ?? null,
            outcomeName: t.observed?.outcomeName ?? null,
          },
          // Signal→Fill latency: when our watcher observed the trade (observed_trades.created_at)
          // to when we recorded our execution (executed_trades.executed_at).
          signalLatencyMs:
            t.trade.executedAt && t.observed?.createdAt
              ? new Date(t.trade.executedAt).getTime() - new Date(t.observed.createdAt).getTime()
              : null,
        })),
        pagination: {
          page,
          limit,
          total: Number(countResult[0]?.count || 0),
        },
      });
    } catch (error) {
      console.error("Error fetching executed trades:", error);
      return c.json(
        { success: false, error: "Failed to fetch trades" },
        500
      );
    }
  }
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
      })
    )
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

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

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
          },
        })
        .from(skippedTrades)
        .leftJoin(
          watchedAddresses,
          eq(skippedTrades.watchedAddressId, watchedAddresses.id)
        )
        .leftJoin(
          observedTrades,
          eq(skippedTrades.observedTradeId, observedTrades.id)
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
        data: trades.map((t) => ({
          ...t.trade,
          watchedAddress: t.address,
          observedTrade: t.observed,
        })),
        pagination: {
          page,
          limit,
          total: Number(countResult[0]?.count || 0),
        },
        reasonBreakdown: reasonBreakdown.reduce(
          (acc, r) => ({ ...acc, [r.reason]: Number(r.count) }),
          {} as Record<string, number>
        ),
      });
    } catch (error) {
      console.error("Error fetching skipped trades:", error);
      return c.json(
        { success: false, error: "Failed to fetch trades" },
        500
      );
    }
  }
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
    })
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
          eq(skippedTrades.observedTradeId, observedTrades.id)
        )
        .leftJoin(
          watchedAddresses,
          eq(skippedTrades.watchedAddressId, watchedAddresses.id)
        )
        .where(whereClause)
        .orderBy(desc(skippedTrades.createdAt))
        .limit(limit);

      const safeNumber = (value: unknown) => {
        const n = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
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
          const latencyMs = observedAt && skippedAt ? skippedAt - observedAt : null;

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
        const idx = Math.min(values.length - 1, Math.max(0, Math.ceil(p * values.length) - 1));
        return values[idx] ?? null;
      };

      const avg = (values: number[]) =>
        values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null;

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
        .sort((a, b) => (b.metrics.deviationPerSec ?? 0) - (a.metrics.deviationPerSec ?? 0))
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
        500
      );
    }
  }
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
      })
    )
  ),
  async (c) => {
    try {
      const { page, limit, status } = c.req.valid("query");
      const offset = (page - 1) * limit;

      const conditions = [];
      if (status) {
        conditions.push(eq(executionIntents.status, status));
      }

      const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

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
      return c.json(
        { success: false, error: "Failed to fetch intents" },
        500
      );
    }
  }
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
    return c.json(
      { success: false, error: "Failed to fetch stats" },
      500
    );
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
          inArray(executionIntents.status, ["pending", "queued"])
        )
      );

    // Try to remove from Redis queue if it exists
    try {
      const { Queue } = await import("bullmq");
      const { config } = await import("../../config/index.js");
      const queue = new Queue("execution", { connection: { url: config.redis.url } });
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
    return c.json(
      { success: false, error: "Failed to cancel intent" },
      500
    );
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
      const queue = new Queue("execution", { connection: { url: config.redis.url } });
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
      message: `Cancelled ${pendingOrQueued.length} pending/queued intents` 
    });
  } catch (error) {
    console.error("Error clearing pending intents:", error);
    return c.json(
      { success: false, error: "Failed to clear pending intents" },
      500
    );
  }
});

/**
 * GET /trades/pending
 * Get pending/queued/executing execution intents that are in-flight
 */
app.get(
  "/pending",
  zValidator("query", PaginationSchema),
  async (c) => {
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
          eq(executionIntents.watchedAddressId, watchedAddresses.id)
        )
        .leftJoin(
          observedTrades,
          eq(executionIntents.observedTradeId, observedTrades.id)
        )
        .where(inArray(executionIntents.status, ["pending", "queued", "executing"]))
        .orderBy(desc(executionIntents.createdAt))
        .limit(limit)
        .offset(offset);

      // Get total count
      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(executionIntents)
        .where(inArray(executionIntents.status, ["pending", "queued", "executing"]));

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
        500
      );
    }
  }
);

/**
 * GET /trades/trader-performance
 * Analyze performance of observed trades by trader (whale performance tracking)
 */
app.get("/trader-performance", async (c) => {
  try {
    // Get recent observed trades with P/L data
    const { getPolymarketClient } = await import("../../services/polymarket-client.js");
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
        eq(observedTrades.watchedAddressId, watchedAddresses.id)
      )
      .orderBy(desc(observedTrades.executedAt))
      .limit(1000);

    // Get unique outcome IDs and fetch current prices
    const outcomeIds = [...new Set(trades.map(t => t.trade.outcomeId))];
    const priceMap = new Map<string, number>();
    
    for (const outcomeId of outcomeIds.slice(0, 50)) { // Limit price fetches
      try {
        const price = await polymarket.getPrice(outcomeId);
        if (price !== null) {
          priceMap.set(outcomeId, parseFloat(price));
        }
      } catch {
        // Skip failed price fetches
      }
    }

    // Calculate performance per trader
    const traderStats = new Map<string, {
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
    }>();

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
    const performance = Array.from(traderStats.values()).map(stats => ({
      ...stats,
      avgPnlPerTrade: stats.tradesWithPrice > 0 ? stats.totalPnl / stats.tradesWithPrice : 0,
      buyWinRate: stats.buyTrades > 0 ? (stats.buyWins / Math.min(stats.buyTrades, stats.tradesWithPrice)) * 100 : 0,
      sellWinRate: stats.sellTrades > 0 ? (stats.sellWins / Math.min(stats.sellTrades, stats.tradesWithPrice)) * 100 : 0,
      overallWinRate: stats.tradesWithPrice > 0 
        ? ((stats.buyWins + stats.sellWins) / stats.tradesWithPrice) * 100 
        : 0,
    })).sort((a, b) => b.totalPnl - a.totalPnl);

    // Calculate aggregate stats
    const aggregate = {
      totalTraders: performance.length,
      totalTrades: performance.reduce((sum, p) => sum + p.totalTrades, 0),
      totalBuyTrades: performance.reduce((sum, p) => sum + p.buyTrades, 0),
      totalSellTrades: performance.reduce((sum, p) => sum + p.sellTrades, 0),
      overallBuyWinRate: performance.reduce((sum, p) => sum + p.buyWins, 0) / 
        Math.max(1, performance.reduce((sum, p) => sum + Math.min(p.buyTrades, p.tradesWithPrice), 0)) * 100,
      overallSellWinRate: performance.reduce((sum, p) => sum + p.sellWins, 0) / 
        Math.max(1, performance.reduce((sum, p) => sum + Math.min(p.sellTrades, p.tradesWithPrice), 0)) * 100,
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
      500
    );
  }
});

export default app;

