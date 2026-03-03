import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { getSystemService } from "../../services/system.js";
import { getTradeStreamService } from "../../services/trade-stream.js";
import { getOnchainWatcherService } from "../../services/onchain-watcher.js";
import { getPolymarketClient } from "../../services/polymarket-client.js";
import { getWatcherService } from "../../services/watcher.js";
import { getExecutorService } from "../../services/executor.js";
import { getRedeemerService } from "../../services/redeemer.js";
import { getTradeActivityTracker } from "../../services/rate-limiter.js";
import { SystemSettingsSchema } from "../../types/index.js";
import { db } from "../../db/index.js";
import { Queue } from "bullmq";
import {
  executedTrades,
  observedTrades,
  skippedTrades,
  systemErrors,
  positions,
  systemState,
  watchedAddresses,
  executionIntents,
} from "../../db/schema.js";
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { config } from "../../config/index.js";
import {
  classifyMarketType,
  bucketExpiryAtOpen,
} from "../../utils/marketClassification.js";

const app = new Hono();
const system = getSystemService();
const polymarket = getPolymarketClient();

/**
 * GET /system/status
 * Get overall system status
 */
app.get("/status", async (c) => {
  try {
    const settings = await system.getSettings();
    const globalPnl = await system.calculateGlobalPnl();
    const rateLimiterStatus = polymarket.getRateLimiterStatus();
    const rateLimiterDetailed = polymarket.getDetailedRateLimiterStatus();
    const tradeStream = getTradeStreamService().getStatus();
    const watcherStatus = getWatcherService().getStatus();

    // Count recent errors
    const hourAgo = new Date(Date.now() - 3600000).toISOString();
    const recentErrors = await db
      .select({ count: sql<number>`count(*)` })
      .from(systemErrors)
      .where(sql`${systemErrors.createdAt} > ${hourAgo}::timestamp`);

    // Get actual wallet balance for position sizing
    // We use the real USDC.e balance, not a calculated "trading base" that subtracts P/L
    const walletBalance = settings.accountBalance;

    // Get simulated wallet balance (for dry run mode)
    const simulatedWalletBalance = await system.getSimulatedWalletBalance();

    // Historical P/L tracking (for display only, not used in position sizing)
    const pnlResult = await db
      .select({ total: sql<string>`COALESCE(SUM(realized_pnl::numeric), 0)` })
      .from(positions);
    const totalRealizedPnl = parseFloat(pnlResult[0]?.total || "0");

    const streamLatency = await db
      .select({
        avgMs: sql<number>`avg(extract(epoch from (${observedTrades.streamReceivedAt} - ${observedTrades.executedAt})) * 1000)`,
        p50Ms: sql<number>`percentile_disc(0.5) within group (order by extract(epoch from (${observedTrades.streamReceivedAt} - ${observedTrades.executedAt})) * 1000)`,
        p90Ms: sql<number>`percentile_disc(0.9) within group (order by extract(epoch from (${observedTrades.streamReceivedAt} - ${observedTrades.executedAt})) * 1000)`,
        p95Ms: sql<number>`percentile_disc(0.95) within group (order by extract(epoch from (${observedTrades.streamReceivedAt} - ${observedTrades.executedAt})) * 1000)`,
        count: sql<number>`count(*)`,
        lastAt: sql<string | null>`max(${observedTrades.streamReceivedAt})`,
      })
      .from(observedTrades)
      .where(
        sql`${observedTrades.streamReceivedAt} IS NOT NULL AND ${observedTrades.executedAt} >= now() - interval '24 hours'`,
      );

    const streamLatencyStats = {
      avgMs: Number(streamLatency[0]?.avgMs ?? 0),
      p50Ms: Number(streamLatency[0]?.p50Ms ?? 0),
      p90Ms: Number(streamLatency[0]?.p90Ms ?? 0),
      p95Ms: Number(streamLatency[0]?.p95Ms ?? 0),
      count: Number(streamLatency[0]?.count ?? 0),
      lastStreamReceivedAt: streamLatency[0]?.lastAt ?? null,
    };

    // Calculate TRUE P/L = Current Portfolio - Initial Balance
    // This shows actual money gained/lost, not just position P/L
    const openPositionsCost = parseFloat(globalPnl.openPositionsCost || "0");
    const currentPortfolio = walletBalance + openPositionsCost;
    const initialBalance = settings.initialWalletBalance || 0;
    const truePnl = initialBalance > 0 ? currentPortfolio - initialBalance : null;

    return c.json({
      success: true,
      data: {
        settings,
        globalPnl: {
          ...globalPnl,
          // Add TRUE P/L (portfolio change from start) alongside position P/L
          truePnl: truePnl !== null ? truePnl.toFixed(8) : null,
          initialWalletBalance: initialBalance || null,
          currentPortfolio: currentPortfolio.toFixed(8),
        },
        rateLimiterStatus,
        rateLimiterDetailed,
        tradeStream: {
          ...tradeStream,
          latency: streamLatencyStats,
        },
        watcher: watcherStatus,
        onchainWatcher: getOnchainWatcherService().getStatus(),
        recentErrorsCount: Number(recentErrors[0]?.count || 0),
        // Position sizing uses actual wallet balance (not reduced by P/L)
        positionSizing: {
          walletBalance,
          simulatedWalletBalance, // Dry run: tracks actual cash flow through trades
          totalRealizedPnl, // Historical P/L (for display)
          tradePercent: settings.tradePercent,
          maxMarketPercent: settings.maxMarketPercent,
          tradeAmount: Math.max(
            walletBalance * (settings.tradePercent / 100),
            1,
          ), // What each trade will be ($)
          maxPerMarket: walletBalance * (settings.maxMarketPercent / 100), // Max exposure per market ($)
        },
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("Error fetching system status:", error);
    return c.json(
      { success: false, error: "Failed to fetch system status" },
      500,
    );
  }
});

/**
 * GET /system/trade-stream/events
 * Recent trade events observed from the realtime stream (in-memory).
 */
app.get(
  "/trade-stream/events",
  zValidator(
    "query",
    z.object({
      limit: z.coerce.number().min(1).max(200).default(50),
    }),
  ),
  async (c) => {
    const { limit } = c.req.valid("query");
    const events = getTradeStreamService().getRecentTrades(limit);
    return c.json({ success: true, data: events });
  },
);

/**
 * GET /system/pnl-by-period
 * Get P/L filtered by time period
 * Uses positions table (same source as calculateGlobalPnl) for consistency
 */
app.get("/pnl-by-period", async (c) => {
  try {
    const period = c.req.query("period") || "all";

    // For "all", just use the main calculation
    if (period === "all") {
      const globalPnl = await system.calculateGlobalPnl();
      return c.json({
        success: true,
        data: {
          period,
          realizedPnl: globalPnl.realizedPnl,
          unrealizedPnl: globalPnl.unrealizedPnl,
          totalPnl: globalPnl.totalPnl,
        },
      });
    }

    // Calculate the start date based on period
    const now = new Date();
    let startDate: Date;

    switch (period) {
      case "1d":
        startDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        break;
      case "7d":
        startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case "1m":
        startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      case "1y":
        startDate = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000);
        break;
      default:
        startDate = new Date(0); // Beginning of time
    }

    // Import positions for the query
    const { positions } = await import("../../db/schema.js");

    // Realized P/L: Sum from positions closed within the period
    const realizedPnlQuery = await db
      .select({ total: sql<string>`COALESCE(SUM(realized_pnl::numeric), 0)` })
      .from(positions)
      .where(
        sql`${positions.closedAt} >= ${startDate.toISOString()}::timestamp`,
      );

    const realizedPnl = parseFloat(realizedPnlQuery[0]?.total || "0");

    // Unrealized P/L: Sum from positions opened within the period that are still open
    const unrealizedPnlQuery = await db
      .select({ total: sql<string>`COALESCE(SUM(unrealized_pnl::numeric), 0)` })
      .from(positions)
      .where(
        sql`${positions.isOpen} = true AND ${positions.openedAt} >= ${startDate.toISOString()}::timestamp`,
      );

    const unrealizedPnl = parseFloat(unrealizedPnlQuery[0]?.total || "0");

    const totalPnl = realizedPnl + unrealizedPnl;

    return c.json({
      success: true,
      data: {
        period,
        realizedPnl: realizedPnl.toFixed(8),
        unrealizedPnl: unrealizedPnl.toFixed(8),
        totalPnl: totalPnl.toFixed(8),
      },
    });
  } catch (error) {
    console.error("Error fetching P/L by period:", error);
    return c.json(
      { success: false, error: "Failed to fetch P/L by period" },
      500,
    );
  }
});

/**
 * GET /system/settings
 * Get system settings
 */
app.get("/settings", async (c) => {
  try {
    const settings = await system.getSettings();
    return c.json({ success: true, data: settings });
  } catch (error) {
    console.error("Error fetching settings:", error);
    return c.json({ success: false, error: "Failed to fetch settings" }, 500);
  }
});

/**
 * PATCH /system/settings
 * Update system settings
 */
app.patch(
  "/settings",
  zValidator("json", SystemSettingsSchema.partial()),
  async (c) => {
    try {
      const input = c.req.valid("json");
      const current = await system.getSettings();
      const effectiveDryRun = input.dryRunMode ?? current.dryRunMode;
      if (
        !effectiveDryRun &&
        input.maxMarketPercent !== undefined &&
        input.maxMarketPercent > 100
      ) {
        return c.json(
          {
            success: false,
            error: "maxMarketPercent > 100 is only allowed in dry run mode.",
          },
          400,
        );
      }
      await system.updateSettings(input, "api");
      const settings = await system.getSettings();

      return c.json({ success: true, data: settings });
    } catch (error) {
      console.error("Error updating settings:", error);
      return c.json(
        { success: false, error: "Failed to update settings" },
        500,
      );
    }
  },
);

/**
 * GET /system/data-coverage
 * Quick stats on how much trade data we have collected:
 * - Followed addresses (observed trades)
 * - Our bot executions (executed trades)
 * Includes overall counts and time coverage (earliest/latest, hours).
 */
app.get("/data-coverage", async (c) => {
  try {
    const observedOverall = await db
      .select({
        count: sql<number>`count(*)`,
        firstAt: sql<string | null>`min(${observedTrades.executedAt})`,
        lastAt: sql<string | null>`max(${observedTrades.executedAt})`,
      })
      .from(observedTrades);

    const executedOverall = await db
      .select({
        count: sql<number>`count(*)`,
        firstAt: sql<
          string | null
        >`min(coalesce(${executedTrades.executedAt}, ${executedTrades.createdAt}))`,
        lastAt: sql<
          string | null
        >`max(coalesce(${executedTrades.executedAt}, ${executedTrades.createdAt}))`,
      })
      .from(executedTrades);

    const skippedOverall = await db
      .select({
        count: sql<number>`count(*)`,
        firstAt: sql<string | null>`min(${skippedTrades.createdAt})`,
        lastAt: sql<string | null>`max(${skippedTrades.createdAt})`,
      })
      .from(skippedTrades);

    const perAddressObserved = await db
      .select({
        watchedAddressId: watchedAddresses.id,
        label: watchedAddresses.label,
        address: watchedAddresses.address,
        count: sql<number>`count(${observedTrades.id})`,
        firstAt: sql<string | null>`min(${observedTrades.executedAt})`,
        lastAt: sql<string | null>`max(${observedTrades.executedAt})`,
      })
      .from(watchedAddresses)
      .leftJoin(
        observedTrades,
        eq(observedTrades.watchedAddressId, watchedAddresses.id),
      )
      .groupBy(watchedAddresses.id)
      .orderBy(desc(sql`count(${observedTrades.id})`));

    const perAddressExecuted = await db
      .select({
        watchedAddressId: watchedAddresses.id,
        label: watchedAddresses.label,
        address: watchedAddresses.address,
        count: sql<number>`count(${executedTrades.id})`,
        firstAt: sql<
          string | null
        >`min(coalesce(${executedTrades.executedAt}, ${executedTrades.createdAt}))`,
        lastAt: sql<
          string | null
        >`max(coalesce(${executedTrades.executedAt}, ${executedTrades.createdAt}))`,
      })
      .from(watchedAddresses)
      .leftJoin(
        executedTrades,
        eq(executedTrades.watchedAddressId, watchedAddresses.id),
      )
      .groupBy(watchedAddresses.id)
      .orderBy(desc(sql`count(${executedTrades.id})`));

    const hoursBetween = (firstAt: string | null, lastAt: string | null) => {
      if (!firstAt || !lastAt) return null;
      const a = new Date(firstAt).getTime();
      const b = new Date(lastAt).getTime();
      if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return 0;
      return (b - a) / (1000 * 60 * 60);
    };

    return c.json({
      success: true,
      data: {
        observed: {
          count: Number(observedOverall[0]?.count || 0),
          firstAt: observedOverall[0]?.firstAt ?? null,
          lastAt: observedOverall[0]?.lastAt ?? null,
          coverageHours: hoursBetween(
            observedOverall[0]?.firstAt ?? null,
            observedOverall[0]?.lastAt ?? null,
          ),
        },
        executed: {
          count: Number(executedOverall[0]?.count || 0),
          firstAt: executedOverall[0]?.firstAt ?? null,
          lastAt: executedOverall[0]?.lastAt ?? null,
          coverageHours: hoursBetween(
            executedOverall[0]?.firstAt ?? null,
            executedOverall[0]?.lastAt ?? null,
          ),
        },
        skipped: {
          count: Number(skippedOverall[0]?.count || 0),
          firstAt: skippedOverall[0]?.firstAt ?? null,
          lastAt: skippedOverall[0]?.lastAt ?? null,
          coverageHours: hoursBetween(
            skippedOverall[0]?.firstAt ?? null,
            skippedOverall[0]?.lastAt ?? null,
          ),
        },
        perAddress: {
          observed: perAddressObserved.map((r) => ({
            watchedAddressId: r.watchedAddressId,
            label: r.label,
            address: r.address,
            count: Number(r.count || 0),
            firstAt: r.firstAt ?? null,
            lastAt: r.lastAt ?? null,
            coverageHours: hoursBetween(r.firstAt ?? null, r.lastAt ?? null),
          })),
          executed: perAddressExecuted.map((r) => ({
            watchedAddressId: r.watchedAddressId,
            label: r.label,
            address: r.address,
            count: Number(r.count || 0),
            firstAt: r.firstAt ?? null,
            lastAt: r.lastAt ?? null,
            coverageHours: hoursBetween(r.firstAt ?? null, r.lastAt ?? null),
          })),
        },
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("Error fetching data coverage:", error);
    return c.json(
      { success: false, error: "Failed to fetch data coverage" },
      500,
    );
  }
});

/**
 * GET /system/analytics/execution-quality
 * Correlate execution latency/slippage with realized outcomes (SELL/REDEEM only).
 */
app.get("/analytics/execution-quality", async (c) => {
  try {
    const days = Number(c.req.query("days") || "7");
    const since = new Date(
      Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000,
    );

    const rows = await db
      .select({
        side: executedTrades.side,
        realizedPnl: executedTrades.realizedPnl,
        slippage: executedTrades.slippage,
        latency: executedTrades.executionLatencyMs,
        executedAt: executedTrades.executedAt,
        createdAt: executedTrades.createdAt,
      })
      .from(executedTrades)
      .where(
        sql`coalesce(${executedTrades.executedAt}, ${executedTrades.createdAt}) >= ${since.toISOString()}::timestamp`,
      );

    const samples = rows
      .filter((r) => r.side === "SELL" || r.side === "REDEEM")
      .map((r) => {
        const pnl = r.realizedPnl != null ? Number(r.realizedPnl) : null;
        const slip = r.slippage != null ? Number(r.slippage) : null;
        const lat = r.latency != null ? Number(r.latency) : null;
        return { pnl, slip, lat };
      })
      .filter((s) => s.pnl != null && Number.isFinite(s.pnl));

    const pearson = (xs: number[], ys: number[]) => {
      if (xs.length !== ys.length || xs.length < 3) return null;
      const n = xs.length;
      const mx = xs.reduce((a, b) => a + b, 0) / n;
      const my = ys.reduce((a, b) => a + b, 0) / n;
      let num = 0;
      let dx = 0;
      let dy = 0;
      for (let i = 0; i < n; i++) {
        const vx = xs[i]! - mx;
        const vy = ys[i]! - my;
        num += vx * vy;
        dx += vx * vx;
        dy += vy * vy;
      }
      const den = Math.sqrt(dx * dy);
      if (!Number.isFinite(den) || den === 0) return null;
      return num / den;
    };

    const pnlAll = samples.map((s) => s.pnl!);
    const wins = pnlAll.filter((p) => p > 0).length;
    const losses = pnlAll.filter((p) => p < 0).length;

    const latPairs = samples
      .filter((s) => s.lat != null && Number.isFinite(s.lat))
      .map((s) => ({ x: s.lat!, y: s.pnl! }));
    const slipPairs = samples
      .filter((s) => s.slip != null && Number.isFinite(s.slip))
      .map((s) => ({ x: s.slip!, y: s.pnl! }));

    return c.json({
      success: true,
      data: {
        windowDays: days,
        tradesConsidered: samples.length,
        wins,
        losses,
        avgRealizedPnl: pnlAll.length
          ? pnlAll.reduce((a, b) => a + b, 0) / pnlAll.length
          : 0,
        latency: {
          samples: latPairs.length,
          pearsonCorr: pearson(
            latPairs.map((p) => p.x),
            latPairs.map((p) => p.y),
          ),
          avgMs: latPairs.length
            ? latPairs.reduce((a, b) => a + b.x, 0) / latPairs.length
            : null,
        },
        slippage: {
          samples: slipPairs.length,
          pearsonCorr: pearson(
            slipPairs.map((p) => p.x),
            slipPairs.map((p) => p.y),
          ),
          avgPct: slipPairs.length
            ? slipPairs.reduce((a, b) => a + b.x, 0) / slipPairs.length
            : null,
        },
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("Error computing execution-quality analytics:", error);
    return c.json(
      {
        success: false,
        error: "Failed to compute execution-quality analytics",
      },
      500,
    );
  }
});

/**
 * GET /system/analytics/market-breakdown
 * P/L breakdown by market type + expiry bucket (short/medium/long) based on Gamma endDate when available.
 */
app.get("/analytics/market-breakdown", async (c) => {
  try {
    const days = Number(c.req.query("days") || "7");
    const since = new Date(
      Date.now() - Math.max(1, days) * 24 * 60 * 60 * 1000,
    );
    const maxMarkets = Number(c.req.query("maxMarkets") || "60");

    const pos = await db
      .select()
      .from(positions)
      .where(
        sql`coalesce(${positions.updatedAt}, ${positions.openedAt}) >= ${since.toISOString()}::timestamp`,
      );

    // Limit markets to avoid huge gamma fanout
    const uniqueMarketIds = [...new Set(pos.map((p) => p.marketId))].slice(
      0,
      Math.max(1, maxMarkets),
    );

    // Fetch end dates via gamma (cached in PolymarketClient)
    const endDateByMarket = new Map<string, Date | null>();
    for (const marketId of uniqueMarketIds) {
      const gm = await polymarket.getGammaMarket(marketId);
      const end = gm?.endDate ? new Date(gm.endDate) : null;
      endDateByMarket.set(
        marketId,
        end && !Number.isNaN(end.getTime()) ? end : null,
      );
    }

    const agg = new Map<
      string,
      {
        marketType: string;
        expiryBucket: string;
        realized: number;
        unrealized: number;
        cost: number;
        count: number;
      }
    >();

    for (const p of pos) {
      const marketType = classifyMarketType({
        marketQuestion: p.marketQuestion,
        marketSlug: p.marketSlug,
      });
      const endDate = endDateByMarket.get(p.marketId) ?? null;
      const expiryBucket = bucketExpiryAtOpen({
        openedAt: new Date(p.openedAt),
        endDate,
      });
      const key = `${marketType}:${expiryBucket}`;

      const cur = agg.get(key) || {
        marketType,
        expiryBucket,
        realized: 0,
        unrealized: 0,
        cost: 0,
        count: 0,
      };
      cur.realized += Number(p.realizedPnl || 0);
      cur.unrealized += Number(p.unrealizedPnl || 0);
      cur.cost += Number(p.totalCost || 0);
      cur.count += 1;
      agg.set(key, cur);
    }

    const buckets = [...agg.values()].sort(
      (a, b) => b.realized + b.unrealized - (a.realized + a.unrealized),
    );

    return c.json({
      success: true,
      data: {
        windowDays: days,
        marketsConsidered: uniqueMarketIds.length,
        positionsConsidered: pos.length,
        breakdown: buckets.map((b) => ({
          marketType: b.marketType,
          expiryBucket: b.expiryBucket,
          realizedPnl: b.realized,
          unrealizedPnl: b.unrealized,
          totalPnl: b.realized + b.unrealized,
          totalCost: b.cost,
          positions: b.count,
        })),
        note:
          uniqueMarketIds.length <
          [...new Set(pos.map((p) => p.marketId))].length
            ? `Truncated markets to ${uniqueMarketIds.length} for performance (use ?maxMarkets=...)`
            : undefined,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error("Error computing market-breakdown analytics:", error);
    return c.json(
      { success: false, error: "Failed to compute market-breakdown analytics" },
      500,
    );
  }
});

/**
 * POST /system/recover-intents
 * Manually trigger recovery of stuck/pending execution intents.
 */
app.post("/recover-intents", async (c) => {
  try {
    const executor = getExecutorService();
    const result = await executor.recoverNow();
    return c.json({ success: true, data: result });
  } catch (error) {
    console.error("Error recovering intents:", error);
    return c.json({ success: false, error: "Failed to recover intents" }, 500);
  }
});

/**
 * GET /system/rate-limit-report
 * Empirical telemetry to help tune Polymarket API usage and reduce TRADE_TOO_OLD.
 */
app.get("/rate-limit-report", async (c) => {
  try {
    const settings = await system.getSettings();
    const polymarket = getPolymarketClient();
    const telemetry = polymarket.getTelemetry();

    const now = new Date();
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);

    const tooOld = await db
      .select({ count: sql<number>`count(*)` })
      .from(skippedTrades)
      .where(
        and(
          eq(skippedTrades.reason, "TRADE_TOO_OLD"),
          gt(skippedTrades.createdAt, hourAgo),
        ),
      );

    const rateLimited = await db
      .select({ count: sql<number>`count(*)` })
      .from(skippedTrades)
      .where(
        and(
          eq(skippedTrades.reason, "RATE_LIMIT_EXCEEDED"),
          gt(skippedTrades.createdAt, hourAgo),
        ),
      );

    // Queue age stats computed using the DB clock (avoids app/DB timezone or clock skew issues).
    const queueStats = await db
      .select({
        oldestAt: sql<Date | string | null>`min(${executionIntents.createdAt})`,
        oldestAtText: sql<
          string | null
        >`min(${executionIntents.createdAt})::text`,
        oldestAgeSec: sql<
          number | null
        >`extract(epoch from (now() - min(${executionIntents.createdAt})))`,
      })
      .from(executionIntents)
      .where(
        inArray(executionIntents.status, ["pending", "queued", "executing"]),
      );

    const oldestAtRaw = queueStats[0]?.oldestAt ?? null;
    const oldestAt =
      oldestAtRaw instanceof Date
        ? oldestAtRaw
        : typeof oldestAtRaw === "string"
          ? new Date(oldestAtRaw)
          : null;

    const oldestAgeSec = queueStats[0]?.oldestAgeSec ?? null;
    const oldestAtText = queueStats[0]?.oldestAtText ?? null;

    // Breakdown so we can see whether backlog is BUYs (bad) vs SELL/REDEEM (expected to wait behind priority)
    const queueCountsByStatus = await db
      .select({
        status: executionIntents.status,
        count: sql<number>`count(*)`,
      })
      .from(executionIntents)
      .where(
        inArray(executionIntents.status, ["pending", "queued", "executing"]),
      )
      .groupBy(executionIntents.status);

    const queueCountsBySide = await db
      .select({
        side: executionIntents.side,
        count: sql<number>`count(*)`,
      })
      .from(executionIntents)
      .where(
        inArray(executionIntents.status, ["pending", "queued", "executing"]),
      )
      .groupBy(executionIntents.side);

    const oldestAgeBySide = await db
      .select({
        side: executionIntents.side,
        oldestAgeSec: sql<
          number | null
        >`extract(epoch from (now() - min(${executionIntents.createdAt})))`,
      })
      .from(executionIntents)
      .where(
        inArray(executionIntents.status, ["pending", "queued", "executing"]),
      )
      .groupBy(executionIntents.side);

    return c.json({
      success: true,
      data: {
        serverTime: now.toISOString(),
        policy: {
          buyMaxAgeSeconds: settings.buyMaxAgeSeconds,
          executorConcurrency: config.safety.executorConcurrency ?? 1,
        },
        polymarketTelemetry: telemetry,
        limiter: polymarket.getDetailedRateLimiterStatus(),
        skipsLastHour: {
          tradeTooOld: Number(tooOld[0]?.count || 0),
          rateLimitExceeded: Number(rateLimited[0]?.count || 0),
        },
        queue: {
          oldestIntentCreatedAt: oldestAt ? oldestAt.toISOString() : null,
          oldestIntentCreatedAtDbText: oldestAtText,
          oldestIntentAgeSec:
            oldestAgeSec == null ? null : Math.max(0, Number(oldestAgeSec)),
          countsByStatus: queueCountsByStatus.reduce<Record<string, number>>(
            (acc, row) => {
              acc[String(row.status)] = Number(row.count || 0);
              return acc;
            },
            {},
          ),
          countsBySide: queueCountsBySide.reduce<Record<string, number>>(
            (acc, row) => {
              acc[String(row.side)] = Number(row.count || 0);
              return acc;
            },
            {},
          ),
          oldestAgeSecBySide: oldestAgeBySide.reduce<
            Record<string, number | null>
          >((acc, row) => {
            acc[String(row.side)] =
              row.oldestAgeSec == null
                ? null
                : Math.max(0, Number(row.oldestAgeSec));
            return acc;
          }, {}),
        },
      },
    });
  } catch (error) {
    console.error("Error fetching rate-limit report:", error);
    // Return more details in dev so we can debug from PowerShell output
    if (config.isDev) {
      const err =
        error instanceof Error
          ? { message: error.message, stack: error.stack }
          : { message: String(error) };
      return c.json(
        {
          success: false,
          error: "Failed to fetch rate-limit report",
          debug: err,
        },
        500,
      );
    }

    return c.json(
      { success: false, error: "Failed to fetch rate-limit report" },
      500,
    );
  }
});

/**
 * POST /system/reset-trading-base-pnl
 * Reset the P/L component of Trading Base to zero
 * (Sets offset to current total P/L, so Trading Base = Starting Balance)
 */
app.post("/reset-trading-base-pnl", async (c) => {
  try {
    // Get current total realized P/L
    const pnlResult = await db
      .select({ total: sql<string>`COALESCE(SUM(realized_pnl::numeric), 0)` })
      .from(positions);
    const totalRealizedPnl = parseFloat(pnlResult[0]?.total || "0");

    // Set the offset to current total P/L
    // This makes adjustedPnl = totalRealizedPnl - offset = 0
    await system.updateSettings(
      { tradingBasePnlOffset: totalRealizedPnl },
      "api",
    );

    const settings = await system.getSettings();

    return c.json({
      success: true,
      message: `Trading Base P/L reset. Offset set to $${totalRealizedPnl.toFixed(2)}. Trading Base is now $${settings.accountBalance.toFixed(2)}.`,
      data: {
        totalRealizedPnl,
        newOffset: totalRealizedPnl,
        newTradingBase: settings.accountBalance,
      },
    });
  } catch (error) {
    console.error("Error resetting Trading Base P/L:", error);
    return c.json(
      { success: false, error: "Failed to reset Trading Base P/L" },
      500,
    );
  }
});

/**
 * POST /system/kill-switch/activate
 * Activate the global kill switch
 */
app.post("/kill-switch/activate", async (c) => {
  try {
    await system.activateKillSwitch("api");

    return c.json({
      success: true,
      message: "Kill switch activated. All trade execution has been halted.",
    });
  } catch (error) {
    console.error("Error activating kill switch:", error);
    return c.json(
      { success: false, error: "Failed to activate kill switch" },
      500,
    );
  }
});

/**
 * POST /system/kill-switch/deactivate
 * Deactivate the global kill switch
 */
app.post("/kill-switch/deactivate", async (c) => {
  try {
    await system.deactivateKillSwitch("api");

    return c.json({
      success: true,
      message: "Kill switch deactivated. Trade execution has resumed.",
    });
  } catch (error) {
    console.error("Error deactivating kill switch:", error);
    return c.json(
      { success: false, error: "Failed to deactivate kill switch" },
      500,
    );
  }
});

/**
 * GET /system/errors
 * Get system errors
 */
app.get(
  "/errors",
  zValidator(
    "query",
    z.object({
      page: z.coerce.number().min(1).default(1),
      limit: z.coerce.number().min(1).max(100).default(20),
      unresolvedOnly: z.coerce.boolean().optional().default(false),
    }),
  ),
  async (c) => {
    try {
      const { page, limit, unresolvedOnly } = c.req.valid("query");
      const offset = (page - 1) * limit;

      const errors = unresolvedOnly
        ? await db
            .select()
            .from(systemErrors)
            .where(eq(systemErrors.resolved, false))
            .orderBy(desc(systemErrors.createdAt))
            .limit(limit)
            .offset(offset)
        : await db
            .select()
            .from(systemErrors)
            .orderBy(desc(systemErrors.createdAt))
            .limit(limit)
            .offset(offset);

      return c.json({
        success: true,
        data: errors,
        pagination: { page, limit },
      });
    } catch (error) {
      console.error("Error fetching errors:", error);
      return c.json({ success: false, error: "Failed to fetch errors" }, 500);
    }
  },
);

/**
 * POST /system/errors/:id/resolve
 * Mark an error as resolved
 */
app.post("/errors/:id/resolve", async (c) => {
  try {
    const id = c.req.param("id");

    await db
      .update(systemErrors)
      .set({
        resolved: true,
        resolvedAt: new Date(),
      })
      .where(eq(systemErrors.id, id));

    return c.json({ success: true });
  } catch (error) {
    console.error("Error resolving error:", error);
    return c.json({ success: false, error: "Failed to resolve error" }, 500);
  }
});

/**
 * DELETE /system/errors
 * Clear all errors (delete from database)
 */
app.delete("/errors", async (c) => {
  try {
    await db.delete(systemErrors);

    return c.json({
      success: true,
      message: "All errors cleared",
    });
  } catch (error) {
    console.error("Error clearing errors:", error);
    return c.json({ success: false, error: "Failed to clear errors" }, 500);
  }
});

/**
 * DELETE /system/failed-jobs
 * Clear all failed jobs from the queue
 */
app.delete("/failed-jobs", async (c) => {
  try {
    const { Queue } = await import("bullmq");

    const queue = new Queue("execution", {
      connection: { url: config.redis.url },
    });
    const failedJobs = await queue.getFailed();

    let removed = 0;
    for (const job of failedJobs) {
      await job.remove();
      removed++;
    }

    await queue.close();

    return c.json({
      success: true,
      message: `Cleared ${removed} failed jobs`,
    });
  } catch (error) {
    console.error("Error clearing failed jobs:", error);
    return c.json(
      { success: false, error: "Failed to clear failed jobs" },
      500,
    );
  }
});

/**
 * POST /system/snapshot
 * Create a P/L snapshot
 */
app.post(
  "/snapshot",
  zValidator(
    "json",
    z.object({
      watchedAddressId: z.string().uuid().optional(),
    }),
  ),
  async (c) => {
    try {
      const { watchedAddressId } = c.req.valid("json");
      await system.createPnlSnapshot(watchedAddressId, "manual");

      return c.json({
        success: true,
        message: "Snapshot created successfully",
      });
    } catch (error) {
      console.error("Error creating snapshot:", error);
      return c.json(
        { success: false, error: "Failed to create snapshot" },
        500,
      );
    }
  },
);

/**
 * POST /system/reset
 * Reset all dry run data (trades, positions, intents)
 * Archives all trade data before clearing for historical analysis
 * Keeps watched addresses but clears their trade history
 * ONLY works in dry run mode for safety
 *
 * Query params:
 *   - force: if "true", proceed with reset even if archiving fails
 */
app.post("/reset", async (c) => {
  try {
    // Check if this is a forced reset (skip archive failure check)
    const forceReset = c.req.query("force") === "true";

    // Safety check: Only allow reset in dry run mode
    const settings = await system.getSettings();
    if (!settings.dryRunMode) {
      return c.json(
        {
          success: false,
          error:
            "Reset is disabled in live mode. This protects your real positions from being lost. Switch to dry run mode first if you need to reset.",
        },
        403,
      );
    }

    // Snapshot current settings so reset never reverts them to defaults.
    // (We intentionally keep tradingBasePnlOffset reset to 0.)
    const settingsSnapshot = settings;
    const resetAccountBalance =
      config.positionSizing.dryRunStartBalance ??
      config.positionSizing.accountBalance;

    const watcher = getWatcherService();
    const executor = getExecutorService();
    const warnings: string[] = [];

    // Stop services temporarily
    try {
      await watcher.stop();
    } catch (error) {
      warnings.push("Failed to stop watcher");
      console.warn("[System] Reset warning: failed to stop watcher", error);
    }
    try {
      await executor.stop();
    } catch (error) {
      warnings.push("Failed to stop executor");
      console.warn("[System] Reset warning: failed to stop executor", error);
    }

    // Clear Polymarket client cache (prevents stale market metadata)
    polymarket.clearCache();
    console.log("[System] Cleared Polymarket cache");

    // Import tables
    const {
      observedTrades,
      executionIntents: _executionIntents,
      executedTrades,
      skippedTrades,
      positions: _positions,
      pnlSnapshots: _pnlSnapshots,
      tradeArchive,
      watchedAddresses,
      systemState,
    } = await import("../../db/schema.js");

    // =========================================================================
    // ARCHIVE TRADE DATA BEFORE CLEARING
    // =========================================================================
    const sessionId = `session_${Date.now()}`;
    const mode = settings.dryRunMode ? "DRY_RUN" : "LIVE";
    let archivedCount = 0;

    console.log(`[System] Archiving trade data to session: ${sessionId}`);

    try {
      // Fetch all observed trades with their related data
      const allObserved = await db
        .select({
          observed: observedTrades,
          address: {
            address: watchedAddresses.address,
            label: watchedAddresses.label,
          },
        })
        .from(observedTrades)
        .leftJoin(
          watchedAddresses,
          eq(observedTrades.watchedAddressId, watchedAddresses.id),
        );

      // Fetch all executed and skipped trades
      const allExecuted = await db.select().from(executedTrades);
      const allSkipped = await db.select().from(skippedTrades);

      // Create lookup maps
      const executedMap = new Map(
        allExecuted.map((e) => [e.observedTradeId, e]),
      );
      const skippedMap = new Map(allSkipped.map((s) => [s.observedTradeId, s]));

      // Archive each observed trade with its outcome
      const archiveRows = [];
      for (const { observed: obs, address } of allObserved) {
        const exec = executedMap.get(obs.id);
        const skip = skippedMap.get(obs.id);

        let botAction = "NO_ACTION";
        if (exec) botAction = "EXECUTED";
        else if (skip) botAction = "SKIPPED";

        // Calculate price differences if executed
        let priceDiffAbsolute: string | null = null;
        let priceDiffPercent: string | null = null;
        let fillRatePercent: string | null = null;

        if (exec && exec.executedPrice) {
          const obsPrice = parseFloat(String(obs.price));
          const execPrice = parseFloat(String(exec.executedPrice));
          const reqSize = parseFloat(String(exec.requestedSize));
          const execSize = exec.executedSize
            ? parseFloat(String(exec.executedSize))
            : reqSize;

          priceDiffAbsolute = (execPrice - obsPrice).toFixed(8);
          priceDiffPercent =
            obsPrice > 0
              ? (((execPrice - obsPrice) / obsPrice) * 100).toFixed(6)
              : null;
          fillRatePercent =
            reqSize > 0 ? ((execSize / reqSize) * 100).toFixed(6) : null;
        }

        // Determine actual mode from orderId
        let actualMode = mode;
        if (exec && exec.orderId) {
          actualMode = exec.orderId.startsWith("dry-run-") ? "DRY_RUN" : "LIVE";
        }

        archiveRows.push({
          sessionId,
          mode: actualMode,
          watchedAddress: address?.address ?? "unknown",
          watchedAddressLabel: address?.label,
          observedTradeId: obs.id,
          sourceTradeId: obs.sourceTradeId,
          observedAt: obs.executedAt ?? obs.createdAt,
          marketId: obs.marketId,
          marketSlug: obs.marketSlug,
          marketQuestion: obs.marketQuestion,
          outcomeId: obs.outcomeId,
          outcomeName: obs.outcomeName,
          observedSide: obs.side,
          observedPrice: obs.price,
          observedSize: obs.size,
          observedTotalValue: obs.totalValue,
          detectionSource: obs.streamReceivedAt ? "STREAM" : "POLL",
          streamReceivedAt: obs.streamReceivedAt,
          botRecordedAt: obs.createdAt, // When bot recorded the observation
          botDecisionAt: exec?.createdAt ?? skip?.createdAt, // When bot decided to execute/skip
          botAction,
          skipReason: skip?.reason,
          skipDetails: skip?.details,
          skipSourcePrice: skip?.sourcePrice,
          skipCurrentPrice: skip?.currentPrice,
          skipPriceDeviation: skip?.priceDeviation,
          skipThreshold: skip?.thresholdAtTime,
          executedTradeId: exec?.id,
          orderId: exec?.orderId,
          executedAt: exec?.executedAt,
          executedSide: exec?.side,
          requestedPrice: exec?.requestedPrice,
          executedPrice: exec?.executedPrice,
          requestedSize: exec?.requestedSize,
          executedSize: exec?.executedSize,
          slippage: exec?.slippage,
          totalCost: exec?.totalCost,
          fees: exec?.fees,
          realizedPnl: exec?.realizedPnl,
          executionStatus: exec?.status,
          executionLatencyMs: exec?.executionLatencyMs,
          priceDiffAbsolute,
          priceDiffPercent,
          fillRatePercent,
        });
      }

      // Batch insert archive rows
      if (archiveRows.length > 0) {
        // Insert in batches of 500 to avoid query size limits
        const batchSize = 500;
        for (let i = 0; i < archiveRows.length; i += batchSize) {
          const batch = archiveRows.slice(i, i + batchSize);
          await db.insert(tradeArchive).values(batch);
        }
        archivedCount = archiveRows.length;
        console.log(
          `[System] Archived ${archivedCount} trades to session ${sessionId}`,
        );
      }
    } catch (archiveError) {
      const errorMessage =
        archiveError instanceof Error
          ? archiveError.message
          : "Unknown archive error";
      console.error("[System] Archive failed:", archiveError);

      // If not forced, return error and ask user what to do
      if (!forceReset) {
        // Restart services before returning error
        try {
          await watcher.start();
        } catch {
          /* ignore */
        }
        try {
          await executor.start();
        } catch {
          /* ignore */
        }

        return c.json(
          {
            success: false,
            archiveFailed: true,
            error: `Failed to archive trade data: ${errorMessage}`,
            tradeCount: await db
              .select({ count: sql<number>`count(*)` })
              .from(observedTrades)
              .then((r) => Number(r[0]?.count || 0)),
            message:
              "Archive failed. You can either cancel the reset to manually backup your data, or force the reset to proceed without archiving (data will be lost).",
          },
          500,
        );
      }

      // Force reset requested - continue but add warning
      warnings.push(`Archive failed (forced reset): ${errorMessage}`);
    }

    // =========================================================================
    // CLEAR ACTIVE TRADE DATA
    // =========================================================================

    // Clear Redis queue
    const queue = new Queue("execution", {
      connection: { url: config.redis.url },
    });
    try {
      await queue.obliterate({ force: true });
    } catch (error) {
      warnings.push("Failed to clear execution queue");
      console.warn(
        "[System] Reset warning: failed to clear execution queue",
        error,
      );
    } finally {
      try {
        await queue.close();
      } catch (error) {
        warnings.push("Failed to close execution queue");
        console.warn(
          "[System] Reset warning: failed to close execution queue",
          error,
        );
      }
    }

    // Truncate trade-related tables (fallback to DELETE if TRUNCATE is not permitted)
    let usedDeleteFallback = false;
    try {
      await db.execute(
        sql`TRUNCATE observed_trades, execution_intents, executed_trades, skipped_trades, positions, pnl_snapshots CASCADE`,
      );
    } catch (truncateError) {
      usedDeleteFallback = true;
      console.warn(
        "[System] TRUNCATE failed, falling back to DELETE for reset:",
        truncateError,
      );
      await db.execute(sql`DELETE FROM executed_trades`);
      await db.execute(sql`DELETE FROM skipped_trades`);
      await db.execute(sql`DELETE FROM execution_intents`);
      await db.execute(sql`DELETE FROM observed_trades`);
      await db.execute(sql`DELETE FROM positions`);
      await db.execute(sql`DELETE FROM pnl_snapshots`);
    }

    // Reset last observed trade IDs and max invested amount for all addresses
    await db.update(watchedAddresses).set({
      lastObservedTradeId: null,
      lastObservedAt: null,
      maxInvestedAmount: null,
      updatedAt: new Date(),
    });

    // Reset simulated wallet balance to the starting balance
    const startingBalance = config.positionSizing.dryRunStartBalance ?? config.positionSizing.accountBalance;
    await system.setSimulatedWalletBalance(startingBalance, "reset");
    console.log(`[System] Reset simulated wallet balance to $${startingBalance.toFixed(2)}`);

    // Reset Trading Base P/L offset (since positions are cleared, offset should be 0)
    const existingOffset = await db
      .select()
      .from(systemState)
      .where(eq(systemState.key, "trading_base_pnl_offset"))
      .limit(1);

    if (existingOffset.length > 0) {
      await db
        .update(systemState)
        .set({ value: 0, updatedAt: new Date(), updatedBy: "reset" })
        .where(eq(systemState.key, "trading_base_pnl_offset"));
    }

    // Re-apply settings (except Trading Base offset) to ensure reset never wipes user config.
    // Force a paused state after reset so no new trades re-populate P/L until you resume.
    await system.updateSettings(
      {
        ...settingsSnapshot,
        tradingBasePnlOffset: 0,
        // Reset simulated wallet balance for dry-run starts.
        accountBalance: resetAccountBalance,
        killSwitchActive: true,
        globalExecutionEnabled: false,
      },
      "reset",
    );

    // Restart services
    try {
      await watcher.start();
    } catch (error) {
      warnings.push("Failed to start watcher");
      console.warn("[System] Reset warning: failed to start watcher", error);
    }
    try {
      await executor.start();
    } catch (error) {
      warnings.push("Failed to start executor");
      console.warn("[System] Reset warning: failed to start executor", error);
    }

    console.log(
      "[System] Reset completed - all trade data cleared and archived",
    );

    return c.json({
      success: true,
      message: `Reset complete. ${archivedCount} trades archived to session ${sessionId}. Active data cleared. Settings preserved.`,
      sessionId,
      archivedCount,
      usedDeleteFallback,
      warnings: warnings.length > 0 ? warnings : undefined,
    });
  } catch (error) {
    console.error("Error resetting system:", error);
    const message =
      error instanceof Error ? error.message : "Failed to reset system";
    return c.json({ success: false, error: message }, 500);
  }
});

/**
 * POST /system/zero-pnl
 * Zero out all P/L values in the database (fresh start)
 * This keeps positions but resets their P/L tracking
 */
app.post("/zero-pnl", async (c) => {
  try {
    // Zero out realized P/L on all positions
    await db.execute(sql`
      UPDATE positions 
      SET realized_pnl = '0', 
          unrealized_pnl = '0',
          updated_at = NOW()
    `);

    // Reset the Trading Base P/L offset to 0
    const existingOffset = await db
      .select()
      .from(systemState)
      .where(eq(systemState.key, "trading_base_pnl_offset"))
      .limit(1);

    if (existingOffset.length > 0) {
      await db
        .update(systemState)
        .set({ value: 0, updatedAt: new Date(), updatedBy: "zero-pnl" })
        .where(eq(systemState.key, "trading_base_pnl_offset"));
    }

    console.log("[System] P/L zeroed out - fresh start");

    return c.json({
      success: true,
      message: "All P/L values reset to zero. Fresh start!",
    });
  } catch (error) {
    console.error("Error zeroing P/L:", error);
    return c.json({ success: false, error: "Failed to zero P/L" }, 500);
  }
});

/**
 * POST /system/update-prices
 * Manually trigger a price update for open positions
 */
app.post("/update-prices", async (c) => {
  try {
    const redeemer = getRedeemerService();
    const result = await redeemer.updateOpenPositionPrices();

    return c.json({
      success: true,
      message: `Updated ${result.updated} positions, ${result.errors} errors`,
      data: result,
    });
  } catch (error) {
    console.error("Error updating prices:", error);
    return c.json({ success: false, error: "Failed to update prices" }, 500);
  }
});

/**
 * POST /system/cancel-stale-orders
 * Cancel LIVE orders that haven't filled after 2 minutes
 */
app.post("/cancel-stale-orders", async (c) => {
  try {
    const executor = getExecutorService();
    const result = await executor.cancelStaleOrders();

    return c.json({
      success: true,
      message:
        result.cancelled > 0
          ? `Cancelled ${result.cancelled} stale orders`
          : "No stale orders to cancel",
      data: result,
    });
  } catch (error) {
    console.error("Error cancelling stale orders:", error);
    return c.json(
      { success: false, error: "Failed to cancel stale orders" },
      500,
    );
  }
});

/**
 * POST /system/redeem-check
 * Manually trigger a check for redeemable positions
 */
app.post("/redeem-check", async (c) => {
  try {
    const redeemer = getRedeemerService();
    const result = await redeemer.checkForRedeemable();

    return c.json({
      success: true,
      message: `Checked ${result.checked} positions, redeemed ${result.redeemed}, ${result.errors} errors`,
      data: result,
    });
  } catch (error) {
    console.error("Error checking for redeemable positions:", error);
    return c.json(
      { success: false, error: "Failed to check for redeemable positions" },
      500,
    );
  }
});

/**
 * GET /system/reconcile
 * Compare database positions with actual on-chain Polymarket holdings
 */
app.get("/reconcile", async (c) => {
  try {
    const { getReconciliationService } =
      await import("../../services/reconciliation.js");
    const reconciler = getReconciliationService();
    const result = await reconciler.reconcile();

    return c.json({
      success: true,
      data: result,
    });
  } catch (error) {
    console.error("Error running reconciliation:", error);
    return c.json(
      { success: false, error: "Failed to run reconciliation" },
      500,
    );
  }
});

/**
 * POST /system/reconcile/fix
 * Auto-fix discrepancies found during reconciliation
 */
app.post("/reconcile/fix", async (c) => {
  try {
    const { getReconciliationService } =
      await import("../../services/reconciliation.js");
    const reconciler = getReconciliationService();

    // First run reconciliation
    const reconcileResult = await reconciler.reconcile();

    // Then fix issues
    const fixResult = await reconciler.autoFix(reconcileResult);

    return c.json({
      success: true,
      message: `Imported ${fixResult.imported} positions, closed ${fixResult.closed} stale positions`,
      data: {
        reconciliation: reconcileResult,
        fixes: fixResult,
      },
    });
  } catch (error) {
    console.error("Error fixing reconciliation:", error);
    return c.json(
      { success: false, error: "Failed to fix reconciliation" },
      500,
    );
  }
});

/**
 * GET /system/failed-jobs
 * Get failed jobs from the execution queue
 */
app.get("/failed-jobs", async (c) => {
  try {
    const { Queue } = await import("bullmq");
    const { config } = await import("../../config/index.js");

    const queue = new Queue("execution", {
      connection: { url: config.redis.url },
    });
    const failedJobs = await queue.getFailed(0, 50); // Get up to 50 failed jobs

    const jobs = await Promise.all(
      failedJobs.map(async (job) => ({
        id: job.id,
        name: job.name,
        data: job.data,
        failedReason: job.failedReason,
        stacktrace: job.stacktrace?.[0]?.substring(0, 500), // Truncate for readability
        attemptsMade: job.attemptsMade,
        timestamp: job.timestamp,
        finishedOn: job.finishedOn,
      })),
    );

    await queue.close();

    return c.json({
      success: true,
      data: jobs,
      count: jobs.length,
    });
  } catch (error) {
    console.error("Error fetching failed jobs:", error);
    return c.json(
      { success: false, error: "Failed to fetch failed jobs" },
      500,
    );
  }
});

/**
 * POST /system/failed-jobs/:id/retry
 * Retry a failed job
 */
app.post("/failed-jobs/:id/retry", async (c) => {
  try {
    const id = c.req.param("id");
    const { Queue } = await import("bullmq");
    const { config } = await import("../../config/index.js");

    const queue = new Queue("execution", {
      connection: { url: config.redis.url },
    });
    const job = await queue.getJob(id);

    if (!job) {
      await queue.close();
      return c.json({ success: false, error: "Job not found" }, 404);
    }

    await job.retry();
    await queue.close();

    return c.json({ success: true, message: "Job queued for retry" });
  } catch (error) {
    console.error("Error retrying job:", error);
    return c.json({ success: false, error: "Failed to retry job" }, 500);
  }
});

/**
 * DELETE /system/failed-jobs/:id
 * Remove a failed job
 */
app.delete("/failed-jobs/:id", async (c) => {
  try {
    const id = c.req.param("id");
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

    return c.json({ success: true, message: "Job removed" });
  } catch (error) {
    console.error("Error removing job:", error);
    return c.json({ success: false, error: "Failed to remove job" }, 500);
  }
});

/**
 * GET /system/health
 * Health check endpoint
 */
app.get("/health", async (c) => {
  try {
    // Simple DB check
    await db.execute(sql`SELECT 1`);

    return c.json({
      success: true,
      status: "healthy",
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return c.json(
      {
        success: false,
        status: "unhealthy",
        error: error instanceof Error ? error.message : "Unknown error",
      },
      503,
    );
  }
});

/**
 * GET /system/realtime-stats
 * Real-time API usage and trade activity stats
 * This endpoint provides live data on API calls per second/minute and trade activity
 */
app.get("/realtime-stats", async (c) => {
  try {
    const polymarket = getPolymarketClient();
    const rateLimiterStats = polymarket.getDetailedRateLimiterStatus();
    const telemetry = polymarket.getTelemetry();
    const tradeActivity = getTradeActivityTracker().getStats();
    const watcherStatus = getWatcherService().getStatus();

    // Calculate rates from the data
    const read = rateLimiterStats.read;
    const trade = rateLimiterStats.trade;

    return c.json({
      success: true,
      data: {
        timestamp: new Date().toISOString(),

        // API Request Stats (actual measured data)
        apiRequests: {
          read: {
            lastSecond: read.callsLastSecond,
            last5Seconds: read.callsLast5Seconds,
            last10Seconds: read.callsLast10Seconds,
            lastMinute: read.callsLastMinute,
            limitPerSecond: read.limitPerSecond,
            limitPerMinute: read.limitPerMinute,
            tokensAvailable: read.available,
            tokensMax: read.max,
            utilizationPct:
              read.limitPerMinute > 0
                ? Math.round((read.callsLastMinute / read.limitPerMinute) * 100)
                : 0,
          },
          trade: {
            lastSecond: trade.callsLastSecond,
            last5Seconds: trade.callsLast5Seconds,
            last10Seconds: trade.callsLast10Seconds,
            lastMinute: trade.callsLastMinute,
            limitPerSecond: trade.limitPerSecond,
            limitPerMinute: trade.limitPerMinute,
            tokensAvailable: trade.available,
            tokensMax: trade.max,
            utilizationPct:
              trade.limitPerMinute > 0
                ? Math.round(
                    (trade.callsLastMinute / trade.limitPerMinute) * 100,
                  )
                : 0,
          },
        },

        // Trade Activity Stats (actual measured data)
        tradeActivity: {
          observed: {
            lastSecond: tradeActivity.observed.lastSecond,
            last10Seconds: tradeActivity.observed.last10Seconds,
            lastMinute: tradeActivity.observed.lastMinute,
            last5Minutes: tradeActivity.observed.last5Minutes,
          },
          executed: {
            lastSecond: tradeActivity.executed.lastSecond,
            last10Seconds: tradeActivity.executed.last10Seconds,
            lastMinute: tradeActivity.executed.lastMinute,
            last5Minutes: tradeActivity.executed.last5Minutes,
          },
          skipped: {
            lastSecond: tradeActivity.skipped.lastSecond,
            last10Seconds: tradeActivity.skipped.last10Seconds,
            lastMinute: tradeActivity.skipped.lastMinute,
            last5Minutes: tradeActivity.skipped.last5Minutes,
          },
        },

        // Telemetry (cumulative since startup)
        telemetry: {
          uptimeSeconds: telemetry.uptimeSec,
          totalReadRequests: telemetry.read.count,
          totalTradeRequests: telemetry.trade.count,
          rateLimitedRead: telemetry.read.rateLimited,
          rateLimitedTrade: telemetry.trade.rateLimited,
          lastReadLatencyMs: telemetry.read.lastLatencyMs,
          lastTradeLatencyMs: telemetry.trade.lastLatencyMs,
          last429: telemetry.last429,
        },

        // Watcher Status
        watcher: {
          isRunning: watcherStatus.isRunning,
          activeWallets: watcherStatus.activeAddresses,
          startedAt: watcherStatus.startedAt,
          uptimeMs: watcherStatus.uptimeMs,
        },
      },
    });
  } catch (error) {
    console.error("Error fetching realtime stats:", error);
    return c.json(
      { success: false, error: "Failed to fetch realtime stats" },
      500,
    );
  }
});

/**
 * GET /system/test-api-credentials
 * Test if Polymarket API credentials are valid and have trading permissions
 */
app.get("/test-api-credentials", async (c) => {
  try {
    const hasCredentials = !!(
      config.polymarket.apiKey &&
      config.polymarket.apiSecret &&
      config.polymarket.apiPassphrase
    );

    if (!hasCredentials) {
      return c.json({
        success: true,
        data: {
          configured: false,
          message: "API credentials not configured in .env file",
          required: [
            "POLYMARKET_API_KEY",
            "POLYMARKET_API_SECRET",
            "POLYMARKET_API_PASSPHRASE",
          ],
        },
      });
    }

    // Try to get API key info from Polymarket
    const client = polymarket;

    // Test read access by fetching a simple endpoint
    let readAccess = false;
    let tradeAccess = false;
    let errorMessage: string | null = null;

    try {
      // Test by getting current prices for a known market
      const testMarket = "0x1234"; // Dummy - will fail but tests auth
      await client.getPrice(testMarket, "buy");
      readAccess = true;
    } catch (error: any) {
      // If error is NOT auth-related, read access works
      if (
        !error.message?.includes("401") &&
        !error.message?.includes("Unauthorized")
      ) {
        readAccess = true;
      } else {
        errorMessage = error.message;
      }
    }

    // For trade access, we'd need to try placing an order (risky)
    // Instead, check if credentials are present and read works
    if (readAccess) {
      tradeAccess = true; // Assume trade access if read works (same credentials)
    }

    return c.json({
      success: true,
      data: {
        configured: true,
        apiKeyPrefix: config.polymarket.apiKey?.substring(0, 8) + "...",
        readAccess,
        tradeAccess,
        errorMessage,
        dryRunMode: config.safety.dryRun,
        message: readAccess
          ? "✅ API credentials appear valid! Ready for live trading."
          : "❌ API credentials may be invalid. Check your .env file.",
      },
    });
  } catch (error) {
    console.error("Error testing API credentials:", error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

/**
 * POST /system/derive-api-keys
 * Use the official SDK to derive API keys for the configured wallet
 * This ensures the API keys are properly linked to your wallet
 */
app.post("/derive-api-keys", async (c) => {
  try {
    const { ClobClient } = await import("@polymarket/clob-client");
    const { Wallet } = await import("@ethersproject/wallet");

    if (!config.wallet.privateKey) {
      return c.json(
        {
          success: false,
          error: "EXECUTION_WALLET_PRIVATE_KEY not configured in .env",
        },
        400,
      );
    }

    const wallet = new Wallet(config.wallet.privateKey);
    const proxyAddress = config.wallet.proxyAddress;

    console.log(`[System] Deriving API keys for wallet: ${wallet.address}`);
    if (proxyAddress) {
      console.log(`[System] Using proxy address: ${proxyAddress}`);
    }

    // Create a client with proxy config if available
    // SignatureType: 0 = EOA, 1 = POLY_PROXY
    const signatureType = proxyAddress ? 1 : 0;

    const client = new ClobClient(
      config.polymarket.apiUrl,
      137, // Polygon
      wallet,
      undefined, // No existing creds
      signatureType,
      proxyAddress || undefined,
    );

    // Derive API keys - this will create or retrieve existing keys
    const creds = await client.createOrDeriveApiKey();

    console.log(`[System] Derived API keys successfully!`);
    console.log(`[System] API Key: ${creds.key}`);
    console.log(`[System] Update your .env file with these credentials.`);

    return c.json({
      success: true,
      message:
        "API keys derived successfully! Update your .env file with these values.",
      data: {
        walletAddress: wallet.address,
        proxyAddress: proxyAddress || "none",
        signatureType: signatureType === 1 ? "POLY_PROXY" : "EOA",
        POLYMARKET_API_KEY: creds.key,
        POLYMARKET_API_SECRET: creds.secret,
        POLYMARKET_API_PASSPHRASE: creds.passphrase,
        instructions: [
          "1. Copy the values above",
          "2. Update your .env file with these new credentials",
          "3. Restart the backend: yarn dev",
          "4. Try the test trade again",
        ],
      },
    });
  } catch (error) {
    console.error("[System] Error deriving API keys:", error);
    return c.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Unknown error deriving API keys",
      },
      500,
    );
  }
});

/**
 * POST /system/update-allowance
 * Update balance allowance for trading (checks Polymarket's internal system)
 */
app.post("/update-allowance", async (c) => {
  try {
    const { ClobClient } = await import("@polymarket/clob-client");
    const { Wallet } = await import("@ethersproject/wallet");

    if (!config.wallet.privateKey) {
      return c.json(
        { success: false, error: "Private key not configured" },
        400,
      );
    }

    const wallet = new Wallet(config.wallet.privateKey);
    const client = new ClobClient(config.polymarket.apiUrl, 137, wallet, {
      key: config.polymarket.apiKey!,
      secret: config.polymarket.apiSecret!,
      passphrase: config.polymarket.apiPassphrase!,
    });

    // Update COLLATERAL (USDC) allowance
    console.log("[System] Checking current USDC balance/allowance...");
    const collateralBefore = await client.getBalanceAllowance({
      asset_type: "COLLATERAL" as any,
    });
    console.log("[System] Current COLLATERAL balance/allowance:", collateralBefore);

    console.log("[System] Updating USDC balance allowance...");
    await client.updateBalanceAllowance({ asset_type: "COLLATERAL" as any });
    console.log("[System] COLLATERAL allowance updated!");

    const collateralAfter = await client.getBalanceAllowance({
      asset_type: "COLLATERAL" as any,
    });

    // Update CONDITIONAL (outcome token) allowance - needed for SELL orders
    console.log("[System] Checking current CONDITIONAL balance/allowance...");
    const conditionalBefore = await client.getBalanceAllowance({
      asset_type: "CONDITIONAL" as any,
    });
    console.log("[System] Current CONDITIONAL balance/allowance:", conditionalBefore);

    console.log("[System] Updating CONDITIONAL balance allowance...");
    await client.updateBalanceAllowance({ asset_type: "CONDITIONAL" as any });
    console.log("[System] CONDITIONAL allowance updated!");

    const conditionalAfter = await client.getBalanceAllowance({
      asset_type: "CONDITIONAL" as any,
    });

    return c.json({
      success: true,
      message: "Balance allowances updated (COLLATERAL + CONDITIONAL)",
      data: {
        collateral: {
          before: collateralBefore,
          after: collateralAfter,
        },
        conditional: {
          before: conditionalBefore,
          after: conditionalAfter,
        },
      },
    });
  } catch (error) {
    console.error("[System] Error updating allowance:", error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

/**
 * POST /system/approve-usdc
 * On-chain approval of USDC for Polymarket's exchange contracts
 * This is required for pure EOA trading without a proxy wallet
 */
app.post("/approve-usdc", async (c) => {
  try {
    const { Wallet } = await import("@ethersproject/wallet");
    const { JsonRpcProvider } = await import("@ethersproject/providers");
    const { Contract } = await import("@ethersproject/contracts");
    const { MaxUint256 } = await import("@ethersproject/constants");

    if (!config.wallet.privateKey) {
      return c.json(
        { success: false, error: "Private key not configured" },
        400,
      );
    }

    // Connect to Polygon via Alchemy
    const provider = new JsonRpcProvider(
      "https://polygon-mainnet.g.alchemy.com/v2/f4wervNh19xDfQtPGuiba",
    );
    const wallet = new Wallet(config.wallet.privateKey, provider);

    console.log(`[System] Approving USDC for wallet: ${wallet.address}`);

    // USDC contracts on Polygon - Polymarket uses USDC.e (bridged)
    const USDC_E_ADDRESS = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174"; // USDC.e (bridged) - POLYMARKET USES THIS
    const USDC_NATIVE_ADDRESS = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"; // Native USDC - NOT used by Polymarket

    // Polymarket CTF Exchange contract (main one from allowances)
    const CTF_EXCHANGE = "0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E";

    // Additional Polymarket contracts that may need approval
    const NEG_RISK_CTF_EXCHANGE = "0xC5d563A36AE78145C45a50134d48A1215220f80a";
    const NEG_RISK_ADAPTER = "0xd91E80cF2E7be2e162c6513ceD06f1dD0dA35296";

    // ERC20 ABI for approve function
    const ERC20_ABI = [
      "function approve(address spender, uint256 amount) returns (bool)",
      "function allowance(address owner, address spender) view returns (uint256)",
      "function balanceOf(address account) view returns (uint256)",
      "function decimals() view returns (uint8)",
      "function symbol() view returns (string)",
    ];

    const usdcE = new Contract(USDC_E_ADDRESS, ERC20_ABI, wallet);
    const usdcNative = new Contract(USDC_NATIVE_ADDRESS, ERC20_ABI, wallet);

    // Check balances of both USDC types
    const [balanceE, balanceNative] = await Promise.all([
      usdcE.balanceOf(wallet.address),
      usdcNative.balanceOf(wallet.address),
    ]);

    const decimals = 6; // Both USDC types have 6 decimals
    const balanceEFormatted =
      parseFloat(balanceE.toString()) / Math.pow(10, decimals);
    const balanceNativeFormatted =
      parseFloat(balanceNative.toString()) / Math.pow(10, decimals);

    console.log(
      `[System] USDC.e Balance: ${balanceEFormatted} USDC.e (Polymarket uses this)`,
    );
    console.log(
      `[System] Native USDC Balance: ${balanceNativeFormatted} USDC (NOT used by Polymarket)`,
    );

    if (balanceE.eq(0)) {
      const message = balanceNative.gt(0)
        ? `You have ${balanceNativeFormatted} Native USDC, but Polymarket requires USDC.e (bridged). You need to swap Native USDC to USDC.e on a DEX like Uniswap/QuickSwap.`
        : "No USDC.e balance in wallet. Please deposit USDC.e (bridged USDC) on Polygon first.";

      return c.json(
        {
          success: false,
          error: message,
          data: {
            walletAddress: wallet.address,
            usdcE: balanceEFormatted,
            usdcNative: balanceNativeFormatted,
            note: "Polymarket requires USDC.e (0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174), not Native USDC",
          },
        },
        400,
      );
    }

    const balanceFormatted = balanceEFormatted;
    const usdc = usdcE;

    const results: any[] = [];
    const contractsToApprove = [
      { name: "CTF Exchange", address: CTF_EXCHANGE },
      { name: "Neg Risk CTF Exchange", address: NEG_RISK_CTF_EXCHANGE },
      { name: "Neg Risk Adapter", address: NEG_RISK_ADAPTER },
    ];

    for (const contract of contractsToApprove) {
      console.log(`[System] Checking allowance for ${contract.name}...`);
      const currentAllowance = await usdc.allowance(
        wallet.address,
        contract.address,
      );

      if (currentAllowance.gt(0)) {
        console.log(`[System] ${contract.name} already approved`);
        results.push({
          contract: contract.name,
          address: contract.address,
          status: "already_approved",
          allowance: currentAllowance.toString(),
        });
      } else {
        console.log(`[System] Approving ${contract.name}...`);
        // Get current gas prices and add buffer
        const feeData = await provider.getFeeData();
        const baseFee =
          feeData.lastBaseFeePerGas ||
          feeData.gasPrice ||
          BigInt("50000000000");
        // maxFeePerGas = baseFee * 2 + tip
        const tip = BigInt("35000000000"); // 35 gwei tip
        const maxFee = BigInt(baseFee.toString()) * BigInt(2) + tip;

        console.log(
          `[System] Gas: baseFee=${baseFee.toString()}, tip=${tip.toString()}, maxFee=${maxFee.toString()}`,
        );

        const tx = await usdc.approve(contract.address, MaxUint256, {
          maxPriorityFeePerGas: tip.toString(),
          maxFeePerGas: maxFee.toString(),
          gasLimit: 100000, // Approval typically uses ~50k gas
        });
        console.log(`[System] Approval tx sent: ${tx.hash}`);
        const receipt = await tx.wait();
        console.log(
          `[System] Approval confirmed in block ${receipt.blockNumber}`,
        );

        results.push({
          contract: contract.name,
          address: contract.address,
          status: "approved",
          txHash: tx.hash,
          blockNumber: receipt.blockNumber,
        });
      }
    }

    return c.json({
      success: true,
      message: "USDC approvals complete! You can now trade.",
      data: {
        walletAddress: wallet.address,
        usdcBalance: balanceFormatted,
        approvals: results,
      },
    });
  } catch (error) {
    console.error("[System] Error approving USDC:", error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

/**
 * POST /system/approve-ctf
 * On-chain approval of Conditional Token Framework (CTF) for Polymarket's exchange contracts
 * This is required for SELLING outcome tokens (ERC-1155)
 */
app.post("/approve-ctf", async (c) => {
  try {
    const { Wallet } = await import("@ethersproject/wallet");
    const { JsonRpcProvider } = await import("@ethersproject/providers");
    const { Contract } = await import("@ethersproject/contracts");

    if (!config.wallet.privateKey) {
      return c.json(
        { success: false, error: "Private key not configured" },
        400,
      );
    }

    const provider = new JsonRpcProvider(
      "https://polygon-mainnet.g.alchemy.com/v2/f4wervNh19xDfQtPGuiba",
    );
    const wallet = new Wallet(config.wallet.privateKey, provider);

    console.log(`[System] Approving CTF for wallet: ${wallet.address}`);

    // CTF contract (Conditional Token Framework) - ERC-1155
    const CTF_CONTRACT = "0x4D97DCd97eC945f40cF65F87097ACe5EA0476045";
    
    // Polymarket exchange contracts that need approval to transfer CTF tokens
    const CTF_EXCHANGE = "0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E";
    const NEG_RISK_CTF_EXCHANGE = "0xC5d563A36AE78145C45a50134d48A1215220f80a";
    const NEG_RISK_ADAPTER = "0xd91E80cF2E7be2e162c6513ceD06f1dD0dA35296";

    // ERC-1155 ABI for setApprovalForAll
    const ERC1155_ABI = [
      "function setApprovalForAll(address operator, bool approved)",
      "function isApprovedForAll(address account, address operator) view returns (bool)",
    ];

    const ctf = new Contract(CTF_CONTRACT, ERC1155_ABI, wallet);

    const results: any[] = [];
    const operatorsToApprove = [
      { name: "CTF Exchange", address: CTF_EXCHANGE },
      { name: "Neg Risk CTF Exchange", address: NEG_RISK_CTF_EXCHANGE },
      { name: "Neg Risk Adapter", address: NEG_RISK_ADAPTER },
    ];

    for (const operator of operatorsToApprove) {
      console.log(`[System] Checking CTF approval for ${operator.name}...`);
      const isApproved = await ctf.isApprovedForAll(wallet.address, operator.address);

      if (isApproved) {
        console.log(`[System] ${operator.name} already approved for CTF`);
        results.push({
          operator: operator.name,
          address: operator.address,
          status: "already_approved",
        });
      } else {
        console.log(`[System] Approving CTF for ${operator.name}...`);
        const feeData = await provider.getFeeData();
        const baseFee = feeData.lastBaseFeePerGas || feeData.gasPrice || BigInt("50000000000");
        const tip = BigInt("35000000000");
        const maxFee = BigInt(baseFee.toString()) * BigInt(2) + tip;

        const tx = await ctf.setApprovalForAll(operator.address, true, {
          maxPriorityFeePerGas: tip.toString(),
          maxFeePerGas: maxFee.toString(),
          gasLimit: 100000,
        });
        console.log(`[System] CTF approval tx sent: ${tx.hash}`);
        const receipt = await tx.wait();
        console.log(`[System] CTF approval confirmed in block ${receipt.blockNumber}`);

        results.push({
          operator: operator.name,
          address: operator.address,
          status: "approved",
          txHash: tx.hash,
          blockNumber: receipt.blockNumber,
        });
      }
    }

    return c.json({
      success: true,
      message: "CTF approvals complete! You can now SELL outcome tokens.",
      data: {
        walletAddress: wallet.address,
        ctfContract: CTF_CONTRACT,
        approvals: results,
      },
    });
  } catch (error) {
    console.error("[System] Error approving CTF:", error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

/**
 * POST /system/test-trade
 * Execute a manual test trade (for testing live trading)
 * Requires: dryRunMode = false, but kill switch can be on
 */
app.post("/test-trade", async (c) => {
  try {
    const body = await c.req.json();
    const { tokenId, side, amount } = body;

    // Validate inputs
    if (!tokenId || !side || !amount) {
      return c.json(
        {
          success: false,
          error: "Missing required fields: tokenId, side, amount",
        },
        400,
      );
    }

    if (side !== "BUY" && side !== "SELL") {
      return c.json(
        {
          success: false,
          error: "Side must be BUY or SELL",
        },
        400,
      );
    }

    const amountNum = parseFloat(amount);
    if (isNaN(amountNum) || amountNum <= 0 || amountNum > 10) {
      return c.json(
        {
          success: false,
          error: "Amount must be between 0 and $10 (safety limit for testing)",
        },
        400,
      );
    }

    // Check if we're in dry run mode
    const settings = await system.getSettings();
    if (settings.dryRunMode) {
      return c.json(
        {
          success: false,
          error:
            "Cannot execute test trade in dry run mode. Set dryRunMode to false first.",
        },
        400,
      );
    }

    // Get current price for the token
    const priceStr = await polymarket.getPrice(tokenId);
    if (!priceStr) {
      return c.json(
        {
          success: false,
          error: "Could not fetch price for token. Is the tokenId valid?",
        },
        400,
      );
    }

    const price = parseFloat(priceStr);
    const size = amountNum / price; // Calculate size based on amount

    console.log(
      `[TestTrade] Executing ${side} for $${amountNum} (${size.toFixed(4)} shares @ $${price.toFixed(4)})`,
    );

    // Execute the trade using placeOrder
    const result = await polymarket.placeOrder({
      tokenId,
      side: side as "BUY" | "SELL",
      size: size.toFixed(6),
      price: priceStr,
    });

    console.log(`[TestTrade] Result:`, result);

    return c.json({
      success: true,
      message: `Test ${side} executed successfully!`,
      data: {
        side,
        tokenId,
        requestedAmount: amountNum,
        price,
        size: size.toFixed(6),
        result,
      },
    });
  } catch (error) {
    console.error("Error executing test trade:", error);
    return c.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      500,
    );
  }
});

/**
 * GET /system/active-markets
 * Get a list of active markets for testing
 */
app.get("/active-markets", async (c) => {
  try {
    // Fetch some active markets from Polymarket
    const markets = await polymarket.getActiveMarkets(5);

    return c.json({
      success: true,
      data: markets.map((m) => ({
        question: m.question,
        slug: m.slug,
        outcomes: m.outcomes?.map((o: any) => ({
          name: o.name,
          tokenId: o.tokenId,
          price: o.price,
        })),
      })),
    });
  } catch (error) {
    console.error("Error fetching active markets:", error);
    return c.json(
      {
        success: false,
        error: "Failed to fetch active markets",
      },
      500,
    );
  }
});

/**
 * GET /system/wallet-positions
 * Get all positions from Polymarket for the configured wallet
 */
app.get("/wallet-positions", async (c) => {
  try {
    const { getOnChainRedeemerService } =
      await import("../../services/onchain-redeemer.js");
    const redeemer = getOnChainRedeemerService();

    const positions = await redeemer.fetchWalletPositions();
    const redeemable = positions.filter(
      (p) => p.redeemable && p.curPrice > 0 && p.size > 0,
    );
    const totalRedeemableValue = redeemable.reduce(
      (sum, p) => sum + p.size * p.curPrice,
      0,
    );
    const usdcBalance = await redeemer.getUsdcBalance();

    return c.json({
      success: true,
      data: {
        walletAddress: config.wallet.address,
        usdcBalance,
        totalPositions: positions.length,
        redeemableCount: redeemable.length,
        totalRedeemableValue,
        positions: positions.map((p) => ({
          title: p.title,
          outcome: p.outcome,
          size: p.size,
          curPrice: p.curPrice,
          currentValue: p.size * p.curPrice,
          redeemable: p.redeemable,
          conditionId: p.conditionId,
          outcomeIndex: p.outcomeIndex,
        })),
      },
    });
  } catch (error) {
    console.error("Error fetching wallet positions:", error);
    return c.json(
      {
        success: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to fetch wallet positions",
      },
      500,
    );
  }
});

/**
 * POST /system/redeem-onchain
 * Redeem all winning positions on-chain via CTF contract
 */
app.post("/redeem-onchain", async (c) => {
  try {
    const { getOnChainRedeemerService } =
      await import("../../services/onchain-redeemer.js");
    const redeemer = getOnChainRedeemerService();

    // Check for dry run mode
    const settings = await system.getSettings();
    if (settings.dryRunMode) {
      // In dry run, just report what would be redeemed
      const redeemable = await redeemer.getRedeemablePositions();
      const totalValue = redeemable.reduce(
        (sum, p) => sum + p.size * p.curPrice,
        0,
      );

      return c.json({
        success: true,
        dryRun: true,
        message: `DRY RUN: Would redeem ${redeemable.length} positions worth ~$${totalValue.toFixed(2)}`,
        data: {
          positions: redeemable.map((p) => ({
            title: p.title,
            outcome: p.outcome,
            shares: p.size,
            value: p.size * p.curPrice,
          })),
        },
      });
    }

    // Execute actual redemptions
    console.log("[System] Starting on-chain redemption...");
    const result = await redeemer.redeemAllWinningPositions();

    return c.json({
      success: true,
      message: `Redeemed ${result.totalRedeemed}/${result.totalChecked} positions for $${result.totalUsdcRedeemed.toFixed(2)} USDC`,
      data: {
        totalChecked: result.totalChecked,
        totalRedeemed: result.totalRedeemed,
        totalUsdcRedeemed: result.totalUsdcRedeemed,
        results: result.results.map((r) => ({
          title: r.title,
          outcome: r.outcome,
          shares: r.shares,
          success: r.success,
          txHash: r.txHash,
          usdcRedeemed: r.usdcRedeemed,
          error: r.error,
        })),
      },
    });
  } catch (error) {
    console.error("Error during on-chain redemption:", error);
    return c.json(
      {
        success: false,
        error:
          error instanceof Error ? error.message : "Failed to redeem positions",
      },
      500,
    );
  }
});

/**
 * POST /system/redeem-single
 * Redeem a single position by condition ID
 */
app.post(
  "/redeem-single",
  zValidator(
    "json",
    z.object({
      conditionId: z.string(),
      outcomeIndex: z.number().min(0).max(1),
    }),
  ),
  async (c) => {
    try {
      const { conditionId, outcomeIndex } = c.req.valid("json");
      const { getOnChainRedeemerService } =
        await import("../../services/onchain-redeemer.js");
      const redeemer = getOnChainRedeemerService();

      // Get all positions and find the matching one
      const positions = await redeemer.fetchWalletPositions();
      const position = positions.find(
        (p) => p.conditionId === conditionId && p.outcomeIndex === outcomeIndex,
      );

      if (!position) {
        return c.json(
          {
            success: false,
            error: "Position not found",
          },
          404,
        );
      }

      if (!position.redeemable) {
        return c.json(
          {
            success: false,
            error:
              "Position is not redeemable (market not resolved or you don't hold the winning outcome)",
          },
          400,
        );
      }

      const result = await redeemer.redeemPosition(position);

      return c.json({
        success: result.success,
        message: result.success
          ? `Redeemed ${result.shares.toFixed(2)} shares for $${result.usdcRedeemed?.toFixed(2)} USDC`
          : `Failed to redeem: ${result.error}`,
        data: result,
      });
    } catch (error) {
      console.error("Error redeeming single position:", error);
      return c.json(
        {
          success: false,
          error:
            error instanceof Error
              ? error.message
              : "Failed to redeem position",
        },
        500,
      );
    }
  },
);

export default app;
