import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { db } from "../../db/index.js";
import {
  executionIntents,
  positions,
  watchedAddresses,
} from "../../db/schema.js";
import { eq, desc, and, sql, inArray } from "drizzle-orm";
import { getPolymarketClient } from "../../services/polymarket-client.js";
import { config } from "../../config/index.js";
import Decimal from "decimal.js";
import { Queue } from "bullmq";
import { getOnChainRedeemerService } from "../../services/onchain-redeemer.js";
import { getReconciliationService } from "../../services/reconciliation.js";

const app = new Hono();
const polymarket = getPolymarketClient();

const EXECUTION_QUEUE_NAME = "execution";
const LIQUIDATION_PREFIX = "liquidate:";

const getExecutionQueue = () =>
  new Queue(EXECUTION_QUEUE_NAME, {
    connection: { url: config.redis.url },
  });

const getExecutionWalletAddress = (): string | null => {
  const wallet = (
    config.wallet.proxyAddress ||
    config.wallet.address ||
    ""
  ).toLowerCase();
  return wallet && wallet.startsWith("0x") ? wallet : null;
};

const getOrCreateExecutionWalletRow = async () => {
  const wallet = getExecutionWalletAddress();
  if (!wallet) return null;

  const existing = await db
    .select()
    .from(watchedAddresses)
    .where(eq(watchedAddresses.address, wallet))
    .limit(1);

  if (existing[0]) return existing[0];

  const [created] = await db
    .insert(watchedAddresses)
    .values({
      address: wallet,
      proxyWallet: wallet,
      label: "Execution wallet (manual)",
      executionEnabled: false,
      percentScale: "100.00",
      priceDeviationThreshold: String(
        config.safety.defaultPriceDeviationThreshold ?? 7,
      ),
      isActive: true,
    })
    .returning();

  return created || null;
};

/**
 * GET /positions/summary
 * Get position summary statistics (must be before /:id route)
 */
app.get("/summary", async (c) => {
  try {
    // Overall stats
    const summary = await db
      .select({
        totalPositions: sql<number>`count(*)`,
        openPositions: sql<number>`count(*) filter (where ${positions.isOpen} = true)`,
        closedPositions: sql<number>`count(*) filter (where ${positions.isOpen} = false)`,
        totalRealizedPnl: sql<string>`coalesce(sum(${positions.realizedPnl}), 0)`,
        realizedPnlOpen: sql<string>`coalesce(sum(${positions.realizedPnl}) filter (where ${positions.isOpen} = true), 0)`,
        realizedPnlClosed: sql<string>`coalesce(sum(${positions.realizedPnl}) filter (where ${positions.isOpen} = false), 0)`,
        totalUnrealizedPnl: sql<string>`coalesce(sum(${positions.unrealizedPnl}) filter (where ${positions.isOpen} = true), 0)`,
        totalCost: sql<string>`coalesce(sum(${positions.totalCost}) filter (where ${positions.isOpen} = true), 0)`,
      })
      .from(positions);

    // By market - group by marketQuestion to combine Yes/No outcomes
    const byMarket = await db
      .select({
        marketQuestion: positions.marketQuestion,
        marketSlug: sql<string>`MIN(${positions.marketSlug})`, // Get any slug for the link
        positionCount: sql<number>`count(*)`,
        totalSize: sql<string>`sum(${positions.size})`,
        totalCost: sql<string>`sum(${positions.totalCost})`,
        realizedPnl: sql<string>`sum(${positions.realizedPnl})`,
        unrealizedPnl: sql<string>`sum(${positions.unrealizedPnl})`,
      })
      .from(positions)
      .where(eq(positions.isOpen, true))
      .groupBy(positions.marketQuestion)
      .orderBy(desc(sql`sum(${positions.totalCost})`))
      .limit(10);

    return c.json({
      success: true,
      data: {
        overall: {
          totalPositions: Number(summary[0]?.totalPositions || 0),
          openPositions: Number(summary[0]?.openPositions || 0),
          closedPositions: Number(summary[0]?.closedPositions || 0),
          totalRealizedPnl: summary[0]?.totalRealizedPnl || "0",
          realizedPnlOpen: summary[0]?.realizedPnlOpen || "0",
          realizedPnlClosed: summary[0]?.realizedPnlClosed || "0",
          totalUnrealizedPnl: summary[0]?.totalUnrealizedPnl || "0",
          totalCost: summary[0]?.totalCost || "0",
        },
        topMarkets: byMarket,
      },
    });
  } catch (error) {
    console.error("Error fetching position summary:", error);
    return c.json({ success: false, error: "Failed to fetch summary" }, 500);
  }
});

/**
 * GET /positions
 * Get all positions with optional filtering
 */
app.get(
  "/",
  zValidator(
    "query",
    z.object({
      openOnly: z.coerce.boolean().optional().default(false),
      closedOnly: z.coerce.boolean().optional().default(false),
      watchedAddressId: z.string().uuid().optional(),
    }),
  ),
  async (c) => {
    try {
      const { openOnly, closedOnly, watchedAddressId } = c.req.valid("query");

      const conditions = [];
      if (openOnly) {
        conditions.push(eq(positions.isOpen, true));
      } else if (closedOnly) {
        conditions.push(eq(positions.isOpen, false));
      }
      if (watchedAddressId) {
        conditions.push(eq(positions.watchedAddressId, watchedAddressId));
      }

      const whereClause =
        conditions.length > 0 ? and(...conditions) : undefined;

      const positionsList = await db
        .select({
          position: positions,
          address: {
            id: watchedAddresses.id,
            address: watchedAddresses.address,
            label: watchedAddresses.label,
          },
        })
        .from(positions)
        .leftJoin(
          watchedAddresses,
          eq(positions.watchedAddressId, watchedAddresses.id),
        )
        .where(whereClause)
        .orderBy(desc(positions.updatedAt));

      return c.json({
        success: true,
        data: positionsList.map((p) => ({
          ...p.position,
          watchedAddress: p.address,
        })),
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

/**
 * POST /positions/close-all
 * Close ALL open positions (must be before /:id routes)
 */
app.post("/close-all", async (c) => {
  try {
    const openPositions = await db
      .select()
      .from(positions)
      .where(eq(positions.isOpen, true));

    if (openPositions.length === 0) {
      return c.json({
        success: true,
        message: "No open positions to close",
        closed: 0,
      });
    }

    let totalRealizedPnl = 0;
    const results = [];

    for (const pos of openPositions) {
      const size = parseFloat(pos.size);
      const entryPrice = parseFloat(pos.averageEntryPrice);
      const lastPrice = parseFloat(pos.lastPrice || "0");
      const realizedPnl = (lastPrice - entryPrice) * size;
      totalRealizedPnl += realizedPnl;

      await db
        .update(positions)
        .set({
          isOpen: false,
          closedAt: new Date(),
          realizedPnl: realizedPnl.toFixed(8),
          unrealizedPnl: "0",
          updatedAt: new Date(),
        })
        .where(eq(positions.id, pos.id));

      results.push({
        id: pos.id,
        market: pos.marketQuestion,
        realizedPnl: realizedPnl,
      });

      console.log(
        `[Positions] Closed: ${pos.marketQuestion} - P/L: $${realizedPnl.toFixed(2)}`,
      );
    }

    return c.json({
      success: true,
      message: `Closed ${openPositions.length} positions`,
      closed: openPositions.length,
      totalRealizedPnl: totalRealizedPnl,
      results,
    });
  } catch (error) {
    console.error("Error closing all positions:", error);
    return c.json({ success: false, error: "Failed to close positions" }, 500);
  }
});

/**
 * POST /positions/liquidate-all
 * Queue SELL orders for all open positions (DB-driven)
 */
app.post("/liquidate-all", async (c) => {
  const body = await (async () => {
    try {
      return await c.req.json();
    } catch {
      return {};
    }
  })();

  const priceBufferPercent = Number(body?.priceBufferPercent ?? 0);
  const redeemOnChain = body?.redeemOnChain === true;
  const bufferMultiplier = Number.isFinite(priceBufferPercent)
    ? Math.max(0, 1 - priceBufferPercent / 100)
    : 1;

  try {
    let redeemResult: {
      totalChecked: number;
      totalRedeemed: number;
      totalUsdcRedeemed: number;
    } | null = null;
    let reconcileResult: {
      closed: number;
      missingOnChain: number;
      errors: string[];
    } | null = null;

    if (redeemOnChain) {
      try {
        const redeemer = getOnChainRedeemerService();
        redeemResult = await redeemer.redeemAllWinningPositions();
        const reconciler = getReconciliationService();
        reconcileResult = await reconciler.autoCloseMissingOnChain();
      } catch (error: any) {
        console.warn("[Positions] On-chain redeem failed:", error);
      }
    }

    const openPositions = await db
      .select()
      .from(positions)
      .where(eq(positions.isOpen, true));

    if (openPositions.length === 0) {
      return c.json({
        success: true,
        message: "No open positions to liquidate",
        queued: 0,
        redeemResult,
        reconcileResult,
        errors: [],
      });
    }

    const queue = getExecutionQueue();
    const errors: string[] = [];
    let queued = 0;

    for (const pos of openPositions) {
      try {
        const size = new Decimal(pos.size || "0");
        if (!size.isFinite() || size.lte(0)) {
          errors.push(`Position ${pos.id}: invalid size ${pos.size}`);
          continue;
        }

        const existing = await db
          .select({ id: executionIntents.id })
          .from(executionIntents)
          .where(
            and(
              sql`${executionIntents.idempotencyKey} LIKE ${`${LIQUIDATION_PREFIX}${pos.id}%`}`,
              inArray(executionIntents.status, [
                "pending",
                "queued",
                "executing",
              ]),
            ),
          )
          .limit(1);

        if (existing.length > 0) {
          continue;
        }

        const currentPrice =
          (await polymarket.getPrice(pos.outcomeId, "sell")) ||
          pos.lastPrice ||
          pos.averageEntryPrice;

        if (!currentPrice) {
          errors.push(`Position ${pos.id}: missing price for ${pos.outcomeId}`);
          continue;
        }

        const limitPrice = new Decimal(currentPrice)
          .times(bufferMultiplier)
          .toFixed(8);

        const idempotencyKey = `${LIQUIDATION_PREFIX}${pos.id}:${Date.now()}`;

        const [intent] = await db
          .insert(executionIntents)
          .values({
            observedTradeId: null,
            watchedAddressId: pos.watchedAddressId,
            idempotencyKey,
            status: "pending",
            marketId: pos.marketId,
            outcomeId: pos.outcomeId,
            side: "SELL",
            sourcePrice: limitPrice,
            sourceSize: size.toFixed(8),
            scaledSize: size.toFixed(8),
            percentScaleApplied: "100.00",
          })
          .returning();

        await queue.add(
          "execute-trade",
          {
            executionIntentId: intent!.id,
            observedTradeId: null,
            watchedAddressId: pos.watchedAddressId,
            marketId: pos.marketId,
            outcomeId: pos.outcomeId,
            side: "SELL",
            scaledSize: size.toFixed(8),
            sourcePrice: limitPrice,
            marketSlug: pos.marketSlug || undefined,
            marketQuestion: pos.marketQuestion || undefined,
            outcomeName: pos.outcomeName || undefined,
            bypassKillSwitch: true,
          },
          {
            jobId: intent!.id,
            priority: 1,
            attempts: 10,
            backoff: { type: "fixed", delay: 2000 },
          },
        );

        await db
          .update(executionIntents)
          .set({ status: "queued", updatedAt: new Date() })
          .where(eq(executionIntents.id, intent!.id));

        queued++;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        errors.push(`Position ${pos.id}: ${msg}`);
      }
    }

    await queue.close();

    return c.json({
      success: true,
      message: `Queued ${queued} liquidation orders`,
      queued,
      redeemResult,
      reconcileResult,
      errors,
    });
  } catch (error) {
    console.error("Error liquidating all positions:", error);
    return c.json(
      { success: false, error: "Failed to queue liquidation orders" },
      500,
    );
  }
});

/**
 * POST /positions/liquidate-wallet-holdings
 * Queue SELL orders based on Polymarket wallet holdings (Data API)
 */
app.post(
  "/liquidate-wallet-holdings",
  zValidator(
    "json",
    z.object({
      priceBufferPercent: z.coerce
        .number()
        .min(0)
        .max(20)
        .optional()
        .default(2),
      redeemOnChain: z.coerce.boolean().optional().default(false),
    }),
  ),
  async (c) => {
    try {
      const { priceBufferPercent, redeemOnChain } = c.req.valid("json");
      const bufferMultiplier = Math.max(0, 1 - priceBufferPercent / 100);

      const executionWallet = await getOrCreateExecutionWalletRow();
      if (!executionWallet) {
        return c.json(
          { success: false, error: "Execution wallet not configured" },
          400,
        );
      }

      const redeemer = getOnChainRedeemerService();
      const walletAddress = getExecutionWalletAddress() || undefined;
      const walletPositions =
        await redeemer.fetchWalletPositions(walletAddress);

      const redeemable = walletPositions.filter(
        (p) => p.redeemable === true && p.curPrice > 0 && p.size > 0,
      );
      const redeemableCount = redeemable.length;
      const totalRedeemableValue = redeemable.reduce(
        (sum, p) => sum + p.size * p.curPrice,
        0,
      );

      const sellable = walletPositions.filter(
        (p) => p.size > 0 && p.curPrice > 0 && p.redeemable !== true,
      );

      if (sellable.length === 0) {
        let redeemResult: {
          totalChecked: number;
          totalRedeemed: number;
          totalUsdcRedeemed: number;
        } | null = null;
        let reconcileResult: {
          closed: number;
          missingOnChain: number;
          errors: string[];
        } | null = null;

        if (redeemOnChain === true && redeemableCount > 0) {
          try {
            const onChainRedeemer = getOnChainRedeemerService();
            redeemResult =
              await onChainRedeemer.redeemAllWinningPositions(walletAddress);
            const reconciler = getReconciliationService();
            reconcileResult = await reconciler.autoCloseMissingOnChain();
          } catch (error) {
            console.warn("[Positions] On-chain redeem failed:", error);
          }
        }

        return c.json({
          success: true,
          message: "No sellable wallet positions found",
          queued: 0,
          sellableCount: 0,
          redeemableCount,
          totalRedeemableValue,
          redeemResult,
          reconcileResult,
          errors: [],
        });
      }

      const queue = getExecutionQueue();
      const errors: string[] = [];
      let queued = 0;
      let redeemResult: {
        totalChecked: number;
        totalRedeemed: number;
        totalUsdcRedeemed: number;
      } | null = null;
      let reconcileResult: {
        closed: number;
        missingOnChain: number;
        errors: string[];
      } | null = null;

      if (redeemOnChain === true && redeemableCount > 0) {
        try {
          const onChainRedeemer = getOnChainRedeemerService();
          redeemResult =
            await onChainRedeemer.redeemAllWinningPositions(walletAddress);
          const reconciler = getReconciliationService();
          reconcileResult = await reconciler.autoCloseMissingOnChain();
        } catch (error) {
          console.warn("[Positions] On-chain redeem failed:", error);
        }
      }

      for (const pos of sellable) {
        try {
          const size = new Decimal(pos.size || 0);
          if (!size.isFinite() || size.lte(0)) {
            errors.push(`Token ${pos.asset}: invalid size ${pos.size}`);
            continue;
          }

          const limitPrice = new Decimal(pos.curPrice || 0)
            .times(bufferMultiplier)
            .toFixed(8);

          if (new Decimal(limitPrice).lte(0)) {
            errors.push(`Token ${pos.asset}: invalid price ${pos.curPrice}`);
            continue;
          }

          const idempotencyKey = `${LIQUIDATION_PREFIX}wallet:${pos.asset}:${Date.now()}`;

          const [intent] = await db
            .insert(executionIntents)
            .values({
              observedTradeId: null,
              watchedAddressId: executionWallet.id,
              idempotencyKey,
              status: "pending",
              marketId: pos.conditionId,
              outcomeId: pos.asset,
              side: "SELL",
              sourcePrice: limitPrice,
              sourceSize: size.toFixed(8),
              scaledSize: size.toFixed(8),
              percentScaleApplied: "100.00",
            })
            .returning();

          await queue.add(
            "execute-trade",
            {
              executionIntentId: intent!.id,
              observedTradeId: null,
              watchedAddressId: executionWallet.id,
              marketId: pos.conditionId,
              outcomeId: pos.asset,
              side: "SELL",
              scaledSize: size.toFixed(8),
              sourcePrice: limitPrice,
              marketSlug: pos.slug || undefined,
              marketQuestion: pos.title || undefined,
              outcomeName: pos.outcome || undefined,
              bypassKillSwitch: true,
            },
            {
              jobId: intent!.id,
              priority: 1,
              attempts: 10,
              backoff: { type: "fixed", delay: 2000 },
            },
          );

          await db
            .update(executionIntents)
            .set({ status: "queued", updatedAt: new Date() })
            .where(eq(executionIntents.id, intent!.id));

          queued++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Unknown error";
          errors.push(`Token ${pos.asset}: ${msg}`);
        }
      }

      await queue.close();

      return c.json({
        success: true,
        message: `Queued ${queued} wallet liquidation orders`,
        queued,
        sellableCount: sellable.length,
        redeemableCount,
        totalRedeemableValue,
        redeemResult,
        reconcileResult,
        errors,
      });
    } catch (error) {
      console.error("Error liquidating wallet holdings:", error);
      return c.json(
        { success: false, error: "Failed to queue wallet liquidation orders" },
        500,
      );
    }
  },
);

/**
 * GET /positions/:id
 * Get a single position with details
 */
app.get("/:id", async (c) => {
  try {
    const id = c.req.param("id");

    const result = await db
      .select({
        position: positions,
        address: {
          id: watchedAddresses.id,
          address: watchedAddresses.address,
          label: watchedAddresses.label,
        },
      })
      .from(positions)
      .leftJoin(
        watchedAddresses,
        eq(positions.watchedAddressId, watchedAddresses.id),
      )
      .where(eq(positions.id, id))
      .limit(1);

    if (!result[0]) {
      return c.json({ success: false, error: "Position not found" }, 404);
    }

    return c.json({
      success: true,
      data: {
        ...result[0].position,
        watchedAddress: result[0].address,
      },
    });
  } catch (error) {
    console.error("Error fetching position:", error);
    return c.json({ success: false, error: "Failed to fetch position" }, 500);
  }
});

/**
 * DELETE /positions/:id
 * Delete a position (for cleanup of old/invalid data)
 */
app.delete("/:id", async (c) => {
  try {
    const id = c.req.param("id");

    const result = await db
      .delete(positions)
      .where(eq(positions.id, id))
      .returning();

    if (result.length === 0) {
      return c.json({ success: false, error: "Position not found" }, 404);
    }

    return c.json({
      success: true,
      message: "Position deleted",
      deleted: result[0],
    });
  } catch (error) {
    console.error("Error deleting position:", error);
    return c.json({ success: false, error: "Failed to delete position" }, 500);
  }
});

/**
 * POST /positions/:id/close
 * Close a position (mark as closed, preserve data)
 */
app.post("/:id/close", async (c) => {
  try {
    const id = c.req.param("id");

    const existing = await db
      .select()
      .from(positions)
      .where(eq(positions.id, id))
      .limit(1);

    if (existing.length === 0) {
      return c.json({ success: false, error: "Position not found" }, 404);
    }

    const pos = existing[0]!;

    // Calculate realized P/L based on current state
    const size = parseFloat(pos.size);
    const entryPrice = parseFloat(pos.averageEntryPrice);
    const lastPrice = parseFloat(pos.lastPrice || "0");
    const realizedPnl = (lastPrice - entryPrice) * size;

    const result = await db
      .update(positions)
      .set({
        isOpen: false,
        closedAt: new Date(),
        realizedPnl: realizedPnl.toFixed(8),
        unrealizedPnl: "0",
        updatedAt: new Date(),
      })
      .where(eq(positions.id, id))
      .returning();

    console.log(
      `[Positions] Closed position ${id}: ${pos.marketQuestion} - P/L: $${realizedPnl.toFixed(2)}`,
    );

    return c.json({
      success: true,
      message: "Position closed",
      position: result[0],
      realizedPnl: realizedPnl,
    });
  } catch (error) {
    console.error("Error closing position:", error);
    return c.json({ success: false, error: "Failed to close position" }, 500);
  }
});

/**
 * POST /positions/archive-by-question
 * Archive (close) positions matching a market question pattern
 * DOES NOT DELETE - marks as closed for audit trail
 */
app.post("/archive-by-question", async (c) => {
  try {
    const body = await c.req.json();
    const searchTerm = body.searchTerm;

    if (!searchTerm || searchTerm.length < 3) {
      return c.json(
        { success: false, error: "Search term must be at least 3 characters" },
        400,
      );
    }

    // Archive (close) positions matching the search term - DO NOT DELETE
    const archived = await db
      .update(positions)
      .set({
        isOpen: false,
        closedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        sql`${positions.marketQuestion} ILIKE ${"%" + searchTerm + "%"} AND ${positions.isOpen} = true`,
      )
      .returning({
        id: positions.id,
        marketQuestion: positions.marketQuestion,
      });

    console.log(
      `[Positions] Archived ${archived.length} positions matching "${searchTerm}"`,
    );

    return c.json({
      success: true,
      message: `Archived ${archived.length} positions matching "${searchTerm}" (not deleted - audit trail preserved)`,
      archived: archived.length,
    });
  } catch (error) {
    console.error("Error archiving positions:", error);
    return c.json(
      { success: false, error: "Failed to archive positions" },
      500,
    );
  }
});

/**
 * POST /positions/cleanup-by-question
 * DEPRECATED - Use archive-by-question instead
 * Kept for backwards compatibility but now archives instead of deleting
 */
app.post("/cleanup-by-question", async (c) => {
  try {
    const body = await c.req.json();
    const searchTerm = body.searchTerm;

    if (!searchTerm || searchTerm.length < 3) {
      return c.json(
        { success: false, error: "Search term must be at least 3 characters" },
        400,
      );
    }

    // NOW ARCHIVES INSTEAD OF DELETING
    const archived = await db
      .update(positions)
      .set({
        isOpen: false,
        closedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        sql`${positions.marketQuestion} ILIKE ${"%" + searchTerm + "%"} AND ${positions.isOpen} = true`,
      )
      .returning({ id: positions.id });

    console.log(
      `[Positions] Archived ${archived.length} positions matching "${searchTerm}" (cleanup now archives, not deletes)`,
    );

    return c.json({
      success: true,
      message: `Archived ${archived.length} positions matching "${searchTerm}" (now archives instead of deleting)`,
      deleted: archived.length, // Keep old response format for compatibility
    });
  } catch (error) {
    console.error("Error archiving positions:", error);
    return c.json(
      { success: false, error: "Failed to archive positions" },
      500,
    );
  }
});

/**
 * POST /positions/refresh-prices
 * Refresh prices for all open positions and update unrealized P/L
 */
app.post("/refresh-prices", async (c) => {
  try {
    // Get all open positions
    const openPositions = await db
      .select()
      .from(positions)
      .where(eq(positions.isOpen, true));

    if (openPositions.length === 0) {
      return c.json({
        success: true,
        message: "No open positions to refresh",
      });
    }

    // Collect all unique token IDs
    const tokenIds = [...new Set(openPositions.map((p) => p.outcomeId))];

    // Fetch prices
    const prices = await polymarket.getPrices(tokenIds);

    // Update each position
    let updated = 0;
    for (const position of openPositions) {
      const currentPrice = prices.get(position.outcomeId);
      if (!currentPrice) continue;

      const size = new Decimal(position.size);
      const avgEntry = new Decimal(position.averageEntryPrice);
      const current = new Decimal(currentPrice);

      const unrealizedPnl = size.times(current.minus(avgEntry));

      await db
        .update(positions)
        .set({
          lastPrice: currentPrice,
          unrealizedPnl: unrealizedPnl.toFixed(8),
          updatedAt: new Date(),
        })
        .where(eq(positions.id, position.id));

      updated++;
    }

    return c.json({
      success: true,
      message: `Refreshed prices for ${updated} positions`,
    });
  } catch (error) {
    console.error("Error refreshing prices:", error);
    return c.json({ success: false, error: "Failed to refresh prices" }, 500);
  }
});

/**
 * POST /positions/refresh-metadata
 * Refresh market metadata (question, slug) for all open positions from Polymarket API
 */
app.post("/refresh-metadata", async (c) => {
  try {
    // Get all open positions
    const openPositions = await db
      .select()
      .from(positions)
      .where(eq(positions.isOpen, true));

    if (openPositions.length === 0) {
      return c.json({
        success: true,
        message: "No open positions to refresh",
        updated: 0,
      });
    }

    // Get unique condition IDs (marketIds)
    const conditionIds = [...new Set(openPositions.map((p) => p.marketId))];

    let updated = 0;
    const errors: string[] = [];

    for (const conditionId of conditionIds) {
      try {
        // Fetch market data from Polymarket CLOB API
        const response = await fetch(
          `https://clob.polymarket.com/markets/${conditionId}`,
        );
        if (!response.ok) {
          errors.push(`Failed to fetch ${conditionId}: ${response.status}`);
          continue;
        }

        const market = (await response.json()) as any;

        // Build a map of token_id -> outcome name
        const tokenOutcomes: Record<string, string> = {};
        if (market?.tokens && Array.isArray(market.tokens)) {
          for (const token of market.tokens as any[]) {
            tokenOutcomes[String(token.token_id)] = String(token.outcome);
          }
        }

        // Update each position with this condition ID (need to update outcome per position)
        const positionsForMarket = openPositions.filter(
          (p) => p.marketId === conditionId,
        );
        for (const position of positionsForMarket) {
          const outcomeName = tokenOutcomes[position.outcomeId] || null;
          await db
            .update(positions)
            .set({
              marketQuestion: market?.question || null,
              marketSlug: market?.market_slug || null,
              outcomeName: outcomeName,
              updatedAt: new Date(),
            })
            .where(eq(positions.id, position.id));
        }

        updated++;
        console.log(
          `[Positions] Updated metadata for ${conditionId}: ${String(market?.question || "").slice(0, 120)} (${positionsForMarket.length} positions)`,
        );

        // Rate limit
        await new Promise((r) => setTimeout(r, 200));
      } catch (err: any) {
        errors.push(`Error for ${conditionId}: ${err.message}`);
      }
    }

    return c.json({
      success: true,
      message: `Refreshed metadata for ${updated}/${conditionIds.length} markets`,
      updated,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) {
    console.error("Error refreshing metadata:", error);
    return c.json({ success: false, error: "Failed to refresh metadata" }, 500);
  }
});

/**
 * POST /positions/backfill-closed-snapshots
 * Best-effort backfill for older closed positions where size/totalCost were incorrectly zeroed.
 *
 * Heuristic (SELL-closed only):
 * - If isOpen=false AND size=0 AND totalCost=0 AND avgEntry>0 AND lastPrice>0 AND realizedPnl != 0
 *   then estimate closedSize = |realizedPnl| / |lastPrice - avgEntry|
 *   and closedCost = avgEntry * closedSize
 *
 * This is intentionally conservative and will skip rows where it can't be confident.
 */
app.post("/backfill-closed-snapshots", async (c) => {
  try {
    const closed = await db
      .select()
      .from(positions)
      .where(eq(positions.isOpen, false));

    let updated = 0;
    let skipped = 0;

    for (const p of closed) {
      const size = new Decimal(p.size || "0");
      const cost = new Decimal(p.totalCost || "0");
      const avgEntry = new Decimal(p.averageEntryPrice || "0");
      const lastPrice = p.lastPrice ? new Decimal(p.lastPrice) : null;
      const realized = new Decimal(p.realizedPnl || "0");

      // Only target rows that were clearly wiped
      if (!size.isZero() || !cost.isZero()) {
        skipped++;
        continue;
      }
      if (
        avgEntry.lte(0) ||
        !lastPrice ||
        lastPrice.lte(0) ||
        realized.isZero()
      ) {
        skipped++;
        continue;
      }

      const denom = lastPrice.minus(avgEntry).abs();
      if (denom.lte(0)) {
        skipped++;
        continue;
      }

      // Estimate closed shares and cost basis
      const estSize = realized.abs().div(denom);
      if (!estSize.isFinite() || estSize.lte(0)) {
        skipped++;
        continue;
      }

      // Guardrails: avoid absurd backfills
      if (estSize.gt(100000)) {
        skipped++;
        continue;
      }

      const estCost = avgEntry.times(estSize);

      await db
        .update(positions)
        .set({
          size: estSize.toFixed(8),
          totalCost: estCost.toFixed(8),
          updatedAt: new Date(),
        })
        .where(eq(positions.id, p.id));

      updated++;
    }

    return c.json({
      success: true,
      updated,
      skipped,
      message: `Backfill complete. Updated ${updated}, skipped ${skipped}.`,
    });
  } catch (error) {
    console.error("Error backfilling closed snapshots:", error);
    return c.json(
      { success: false, error: "Failed to backfill closed snapshots" },
      500,
    );
  }
});

/**
 * POST /positions/import-from-polymarket
 * Import positions from Polymarket's trade history
 * Reconstructs positions from buy trades for accurate P/L tracking
 */
app.post("/import-from-polymarket", async (c) => {
  try {
    const walletAddress = config.wallet.address;
    if (!walletAddress) {
      return c.json(
        { success: false, error: "Wallet address not configured" },
        400,
      );
    }

    console.log(`[Import] Fetching trade history for ${walletAddress}...`);

    // Fetch trades from Polymarket
    const response = await fetch(
      `https://data-api.polymarket.com/activity?user=${walletAddress}&limit=200`,
    );
    const trades = (await response.json()) as any[];

    // Filter to BUY trades only
    const buyTrades = (Array.isArray(trades) ? trades : []).filter(
      (t: any) => t.type === "TRADE" && t.side === "BUY",
    );
    console.log(`[Import] Found ${buyTrades.length} BUY trades`);

    // Group by asset (outcome token)
    const positionMap: Record<
      string,
      {
        marketId: string;
        outcomeId: string;
        marketSlug: string;
        marketQuestion: string;
        outcomeName: string;
        side: string;
        totalSize: number;
        totalCost: number;
        trades: number;
      }
    > = {};

    for (const trade of buyTrades) {
      const key = trade.asset;
      if (!positionMap[key]) {
        positionMap[key] = {
          marketId: trade.conditionId || trade.slug,
          outcomeId: trade.asset,
          marketSlug: trade.slug,
          marketQuestion: trade.title,
          outcomeName: trade.outcome,
          side: "BUY",
          totalSize: 0,
          totalCost: 0,
          trades: 0,
        };
      }
      const size = parseFloat(trade.size);
      const price = parseFloat(trade.price);
      positionMap[key].totalSize += size;
      positionMap[key].totalCost += size * price;
      positionMap[key].trades++;
    }

    // Import each position
    const imported: string[] = [];
    const errors: string[] = [];

    for (const [outcomeId, pos] of Object.entries(positionMap)) {
      try {
        const avgPrice = pos.totalSize > 0 ? pos.totalCost / pos.totalSize : 0;

        // Check if an OPEN position already exists for this outcome
        // This prevents creating duplicates during import
        const existing = await db
          .select()
          .from(positions)
          .where(
            and(eq(positions.outcomeId, outcomeId), eq(positions.isOpen, true)),
          )
          .limit(1);

        if (existing.length > 0) {
          console.log(
            `[Import] Open position already exists for ${pos.marketQuestion.substring(0, 40)}...`,
          );
          continue;
        }

        // Get first watched address to use as default (required by schema)
        const defaultAddress = await db
          .select()
          .from(watchedAddresses)
          .limit(1);
        const watchedAddressId = defaultAddress[0]?.id;

        if (!watchedAddressId) {
          errors.push(
            `${pos.marketQuestion.substring(0, 30)}: No watched address found`,
          );
          continue;
        }

        // Insert new position
        await db.insert(positions).values({
          watchedAddressId: watchedAddressId, // Use first watched address
          marketId: pos.marketId,
          outcomeId: pos.outcomeId,
          marketSlug: pos.marketSlug,
          marketQuestion: pos.marketQuestion,
          outcomeName: pos.outcomeName,
          size: pos.totalSize.toFixed(8),
          averageEntryPrice: avgPrice.toFixed(8),
          totalCost: pos.totalCost.toFixed(8),
          realizedPnl: "0",
          unrealizedPnl: "0",
          lastPrice: avgPrice.toFixed(8),
          isOpen: true,
          updatedAt: new Date(),
        });

        imported.push(
          `${pos.marketQuestion.substring(0, 50)}: ${pos.totalSize.toFixed(2)} @ $${avgPrice.toFixed(4)}`,
        );
        console.log(
          `[Import] Imported: ${pos.marketQuestion.substring(0, 40)}... (${pos.totalSize.toFixed(2)} shares @ $${avgPrice.toFixed(4)})`,
        );
      } catch (error) {
        const msg = error instanceof Error ? error.message : "Unknown error";
        errors.push(`${pos.marketQuestion.substring(0, 30)}: ${msg}`);
        console.error(`[Import] Error importing position:`, error);
      }
    }

    return c.json({
      success: true,
      message: `Imported ${imported.length} positions from Polymarket`,
      imported: imported.length,
      skipped: Object.keys(positionMap).length - imported.length,
      positions: imported,
      errors: errors.length > 0 ? errors : undefined,
    });
  } catch (error) {
    console.error("Error importing positions:", error);
    return c.json({ success: false, error: "Failed to import positions" }, 500);
  }
});

export default app;
