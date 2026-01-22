import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { getSystemService } from "../../services/system.js";
import {
  WatchedAddressInputSchema,
  UpdateWatchedAddressSchema,
  PaginationSchema,
} from "../../types/index.js";
import { db } from "../../db/index.js";
import {
  observedTrades,
  executedTrades,
  skippedTrades,
  positions,
} from "../../db/schema.js";
import { eq, desc, and, sql } from "drizzle-orm";

const app = new Hono();
const system = getSystemService();

/**
 * GET /addresses
 * List all watched addresses
 */
app.get(
  "/",
  zValidator(
    "query",
    z.object({
      includeRemoved: z.coerce.boolean().optional().default(false),
    }),
  ),
  async (c) => {
    try {
      const { includeRemoved } = c.req.valid("query");
      const addresses = await system.getWatchedAddresses(includeRemoved);

      // Enrich with stats
      const enriched = await Promise.all(
        addresses.map(async (addr) => {
          const pnl = await system.calculateAddressPnl(addr.id);
          return {
            ...addr,
            stats: pnl,
          };
        }),
      );

      return c.json({ success: true, data: enriched });
    } catch (error) {
      console.error("Error fetching addresses:", error);
      return c.json(
        { success: false, error: "Failed to fetch addresses" },
        500,
      );
    }
  },
);

/**
 * GET /addresses/performance-comparison
 * Compare whale performance vs our execution performance per address
 * NOTE: This must be defined BEFORE /:id to avoid route conflicts
 */
app.get("/performance-comparison", async (c) => {
  try {
    const { getPolymarketClient } =
      await import("../../services/polymarket-client.js");
    const polymarket = getPolymarketClient();

    // Only get ACTIVE addresses (not removed ones) that are NOT paused
    const allAddresses = await system.getWatchedAddresses(false);
    const addresses = allAddresses.filter(
      (addr) => addr.executionEnabled !== false,
    );

    const comparisons = await Promise.all(
      addresses.map(async (addr) => {
        // Get COUNTS first (for accurate totals)
        const observedCountResult = await db
          .select({ count: sql<number>`count(*)` })
          .from(observedTrades)
          .where(eq(observedTrades.watchedAddressId, addr.id));
        const observedCount = Number(observedCountResult[0]?.count || 0);

        const executedCountResult = await db
          .select({ count: sql<number>`count(*)` })
          .from(executedTrades)
          .where(eq(executedTrades.watchedAddressId, addr.id));
        const executedCount = Number(executedCountResult[0]?.count || 0);

        // Count successful trades (status = "filled" in dry run, "matched" in live)
        const successCountResult = await db
          .select({ count: sql<number>`count(*)` })
          .from(executedTrades)
          .where(
            and(
              eq(executedTrades.watchedAddressId, addr.id),
              sql`${executedTrades.status} IN ('filled', 'matched')`,
            ),
          );
        const matchedCount = Number(successCountResult[0]?.count || 0);

        const skippedCountResult = await db
          .select({ count: sql<number>`count(*)` })
          .from(skippedTrades)
          .where(eq(skippedTrades.watchedAddressId, addr.id));
        const skippedCount = Number(skippedCountResult[0]?.count || 0);

        // Get recent observed trades for price analysis (limited for performance)
        const observed = await db
          .select()
          .from(observedTrades)
          .where(eq(observedTrades.watchedAddressId, addr.id))
          .orderBy(desc(observedTrades.executedAt))
          .limit(100);

        // Get executed trades (limited for performance)
        const executed = await db
          .select()
          .from(executedTrades)
          .where(eq(executedTrades.watchedAddressId, addr.id))
          .orderBy(desc(executedTrades.executedAt))
          .limit(100);

        // Get skipped trades for reason analysis
        const skipped = await db
          .select()
          .from(skippedTrades)
          .where(eq(skippedTrades.watchedAddressId, addr.id))
          .limit(200);

        // Get our positions created from copying this address
        const ourPositions = await db
          .select()
          .from(positions)
          .where(eq(positions.watchedAddressId, addr.id));

        // Calculate our P/L from positions
        let ourRealizedPnl = 0;
        let ourUnrealizedPnl = 0;
        let ourTotalInvested = 0;

        for (const pos of ourPositions) {
          ourRealizedPnl += parseFloat(pos.realizedPnl || "0");
          ourUnrealizedPnl += parseFloat(pos.unrealizedPnl || "0");
          if (pos.isOpen) {
            ourTotalInvested += parseFloat(pos.totalCost || "0");
          }
        }

        // Get current prices for observed trades to estimate whale P/L
        const outcomeIds = [...new Set(observed.map((t) => t.outcomeId))];
        const priceMap = new Map<string, number>();

        for (const outcomeId of outcomeIds.slice(0, 30)) {
          try {
            const price = await polymarket.getPrice(outcomeId);
            if (price !== null) {
              priceMap.set(outcomeId, parseFloat(price));
            }
          } catch {
            // Skip
          }
        }

        // Calculate whale's estimated P/L
        let whaleEstimatedPnl = 0;
        let whaleTradesWithPrice = 0;
        let whaleBuyWins = 0;
        let whaleSellWins = 0;
        let whaleBuyCount = 0;
        let whaleSellCount = 0;

        for (const trade of observed) {
          const currentPrice = priceMap.get(trade.outcomeId);
          if (currentPrice !== undefined) {
            whaleTradesWithPrice++;
            const tradePrice = parseFloat(trade.price);
            const tradeSize = parseFloat(trade.size);

            if (trade.side === "BUY") {
              whaleBuyCount++;
              const pnl = (currentPrice - tradePrice) * tradeSize;
              whaleEstimatedPnl += pnl;
              if (pnl > 0) whaleBuyWins++;
            } else {
              whaleSellCount++;
              const pnl = (tradePrice - currentPrice) * tradeSize;
              whaleEstimatedPnl += pnl;
              if (pnl > 0) whaleSellWins++;
            }
          }
        }

        // Analyze skipped trades - what did we miss?
        const skippedByReason: Record<string, number> = {};
        let missedProfitableCount = 0;
        let missedProfitableValue = 0;

        for (const skip of skipped) {
          const reason = skip.reason || "UNKNOWN";
          skippedByReason[reason] = (skippedByReason[reason] || 0) + 1;

          // Check if skipped trade would have been profitable
          const observedTrade = observed.find(
            (o) => o.id === skip.observedTradeId,
          );
          if (observedTrade) {
            const currentPrice = priceMap.get(observedTrade.outcomeId);
            if (currentPrice !== undefined) {
              const tradePrice = parseFloat(observedTrade.price);
              const tradeSize = parseFloat(observedTrade.size);
              let pnl = 0;

              if (observedTrade.side === "BUY") {
                pnl = (currentPrice - tradePrice) * tradeSize;
              } else {
                pnl = (tradePrice - currentPrice) * tradeSize;
              }

              if (pnl > 0) {
                missedProfitableCount++;
                missedProfitableValue += pnl;
              }
            }
          }
        }

        // Calculate execution rate (use accurate counts from above)
        const failedCount = executedCount - matchedCount;

        return {
          address: {
            id: addr.id,
            address: addr.address,
            label: addr.label,
            proxyWallet: addr.proxyWallet,
            isEnabled: addr.isEnabled,
          },
          whale: {
            totalObserved: observedCount,
            tradesWithPrice: whaleTradesWithPrice,
            estimatedPnl: whaleEstimatedPnl,
            buyCount: whaleBuyCount,
            sellCount: whaleSellCount,
            buyWinRate:
              whaleBuyCount > 0 ? (whaleBuyWins / whaleBuyCount) * 100 : 0,
            sellWinRate:
              whaleSellCount > 0 ? (whaleSellWins / whaleSellCount) * 100 : 0,
          },
          us: {
            executedCount: executedCount,
            matchedCount: matchedCount,
            failedCount: failedCount,
            skippedCount: skippedCount,
            positionsCount: ourPositions.length,
            openPositions: ourPositions.filter((p) => p.isOpen).length,
            realizedPnl: ourRealizedPnl,
            unrealizedPnl: ourUnrealizedPnl,
            totalPnl: ourRealizedPnl + ourUnrealizedPnl,
            totalInvested: ourTotalInvested,
          },
          missed: {
            skippedByReason,
            profitableSkipped: missedProfitableCount,
            missedProfitValue: missedProfitableValue,
          },
          copyEfficiency: {
            executionRate:
              observedCount > 0 ? (matchedCount / observedCount) * 100 : 0,
            pnlDifference:
              ourRealizedPnl + ourUnrealizedPnl - whaleEstimatedPnl,
          },
        };
      }),
    );

    // Aggregate stats
    const aggregate = {
      totalAddresses: comparisons.length,
      totalWhaleObserved: comparisons.reduce(
        (sum, c) => sum + c.whale.totalObserved,
        0,
      ),
      totalOurExecuted: comparisons.reduce(
        (sum, c) => sum + c.us.matchedCount,
        0,
      ),
      totalWhaleEstimatedPnl: comparisons.reduce(
        (sum, c) => sum + c.whale.estimatedPnl,
        0,
      ),
      totalOurPnl: comparisons.reduce((sum, c) => sum + c.us.totalPnl, 0),
      totalMissedProfit: comparisons.reduce(
        (sum, c) => sum + c.missed.missedProfitValue,
        0,
      ),
      overallExecutionRate:
        comparisons.reduce(
          (sum, c) => sum + c.copyEfficiency.executionRate,
          0,
        ) / Math.max(1, comparisons.length),
    };

    return c.json({
      success: true,
      data: {
        aggregate,
        addresses: comparisons,
      },
    });
  } catch (error) {
    console.error("Error calculating performance comparison:", error);
    return c.json(
      { success: false, error: "Failed to calculate performance comparison" },
      500,
    );
  }
});

/**
 * GET /addresses/:id
 * Get a single watched address with details
 */
app.get("/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const address = await system.getWatchedAddress(id);

    if (!address) {
      return c.json({ success: false, error: "Address not found" }, 404);
    }

    const pnl = await system.calculateAddressPnl(id);

    return c.json({
      success: true,
      data: {
        ...address,
        stats: pnl,
      },
    });
  } catch (error) {
    console.error("Error fetching address:", error);
    return c.json({ success: false, error: "Failed to fetch address" }, 500);
  }
});

/**
 * POST /addresses
 * Add a new watched address
 */
app.post("/", zValidator("json", WatchedAddressInputSchema), async (c) => {
  try {
    const input = c.req.valid("json");
    const address = await system.addWatchedAddress(input);

    return c.json({ success: true, data: address }, 201);
  } catch (error) {
    console.error("Error adding address:", error);
    const message =
      error instanceof Error ? error.message : "Failed to add address";
    return c.json({ success: false, error: message }, 400);
  }
});

/**
 * PATCH /addresses/:id
 * Update a watched address
 */
app.patch("/:id", zValidator("json", UpdateWatchedAddressSchema), async (c) => {
  try {
    const id = c.req.param("id");
    const input = c.req.valid("json");
    const address = await system.updateWatchedAddress(id, input);

    if (!address) {
      return c.json({ success: false, error: "Address not found" }, 404);
    }

    return c.json({ success: true, data: address });
  } catch (error) {
    console.error("Error updating address:", error);
    return c.json({ success: false, error: "Failed to update address" }, 500);
  }
});

/**
 * DELETE /addresses/:id
 * Remove a watched address (soft delete)
 */
app.delete("/:id", async (c) => {
  try {
    const id = c.req.param("id");
    await system.removeWatchedAddress(id);

    return c.json({ success: true });
  } catch (error) {
    console.error("Error removing address:", error);
    return c.json({ success: false, error: "Failed to remove address" }, 500);
  }
});

/**
 * GET /addresses/:id/observed-trades
 * Get observed trades for an address
 */
app.get(
  "/:id/observed-trades",
  zValidator("query", PaginationSchema),
  async (c) => {
    try {
      const id = c.req.param("id");
      const { page, limit } = c.req.valid("query");
      const offset = (page - 1) * limit;

      const trades = await db
        .select()
        .from(observedTrades)
        .where(eq(observedTrades.watchedAddressId, id))
        .orderBy(desc(observedTrades.executedAt))
        .limit(limit)
        .offset(offset);

      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(observedTrades)
        .where(eq(observedTrades.watchedAddressId, id));

      return c.json({
        success: true,
        data: trades,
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
 * GET /addresses/:id/executed-trades
 * Get executed trades for an address
 */
app.get(
  "/:id/executed-trades",
  zValidator("query", PaginationSchema),
  async (c) => {
    try {
      const id = c.req.param("id");
      const { page, limit } = c.req.valid("query");
      const offset = (page - 1) * limit;

      const trades = await db
        .select()
        .from(executedTrades)
        .where(eq(executedTrades.watchedAddressId, id))
        .orderBy(desc(executedTrades.executedAt))
        .limit(limit)
        .offset(offset);

      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(executedTrades)
        .where(eq(executedTrades.watchedAddressId, id));

      return c.json({
        success: true,
        data: trades,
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
 * GET /addresses/:id/skipped-trades
 * Get skipped trades for an address
 */
app.get(
  "/:id/skipped-trades",
  zValidator("query", PaginationSchema),
  async (c) => {
    try {
      const id = c.req.param("id");
      const { page, limit } = c.req.valid("query");
      const offset = (page - 1) * limit;

      const trades = await db
        .select()
        .from(skippedTrades)
        .where(eq(skippedTrades.watchedAddressId, id))
        .orderBy(desc(skippedTrades.createdAt))
        .limit(limit)
        .offset(offset);

      const countResult = await db
        .select({ count: sql<number>`count(*)` })
        .from(skippedTrades)
        .where(eq(skippedTrades.watchedAddressId, id));

      return c.json({
        success: true,
        data: trades,
        pagination: {
          page,
          limit,
          total: Number(countResult[0]?.count || 0),
        },
      });
    } catch (error) {
      console.error("Error fetching skipped trades:", error);
      return c.json({ success: false, error: "Failed to fetch trades" }, 500);
    }
  },
);

/**
 * GET /addresses/:id/positions
 * Get positions for an address
 */
app.get(
  "/:id/positions",
  zValidator(
    "query",
    z.object({
      openOnly: z.coerce.boolean().optional().default(false),
    }),
  ),
  async (c) => {
    try {
      const id = c.req.param("id");
      const { openOnly } = c.req.valid("query");

      let query = db
        .select()
        .from(positions)
        .where(eq(positions.watchedAddressId, id))
        .orderBy(desc(positions.updatedAt));

      if (openOnly) {
        query = db
          .select()
          .from(positions)
          .where(
            and(eq(positions.watchedAddressId, id), eq(positions.isOpen, true)),
          )
          .orderBy(desc(positions.updatedAt));
      }

      const positionsList = await query;

      return c.json({
        success: true,
        data: positionsList,
      });
    } catch (error) {
      console.error("Error fetching positions:", error);
      return c.json(
        { success: false, error: "Failed to fetch positions" },
        500,
      );
    }
  },
);

export default app;
