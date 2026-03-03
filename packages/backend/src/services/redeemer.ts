import { db } from "../db/index.js";
import { positions, systemState } from "../db/schema.js";
import { eq } from "drizzle-orm";
import { getPolymarketClient } from "./polymarket-client.js";
import { getOnChainRedeemerService } from "./onchain-redeemer.js";
import { getReconciliationService } from "./reconciliation.js";
import { getSystemService } from "./system.js";
import { config } from "../config/index.js";
import { toDecimal } from "../types/index.js";

/**
 * Auto-Redemption Service
 *
 * Periodically checks open positions for resolved markets
 * and automatically redeems winning positions.
 */
export class RedeemerService {
  private client = getPolymarketClient();
  private isRunning = false;
  private redeemIntervalId: NodeJS.Timeout | null = null;
  private priceIntervalId: NodeJS.Timeout | null = null;
  private reconcileIntervalId: NodeJS.Timeout | null = null;
  private redeemCheckInProgress = false;
  private readonly REDEEM_CHECK_INTERVAL_MS = 60 * 1000; // 1 minute (was 15 minutes)
  private readonly PRICE_UPDATE_INTERVAL_MS = 30 * 1000; // 30 seconds
  private readonly RECONCILE_HYGIENE_INTERVAL_MS = 30 * 60 * 1000; // 30 minutes

  /**
   * Start the auto-redemption service
   */
  async start(): Promise<void> {
    if (this.isRunning) return;

    console.log(
      "[Redeemer] Starting auto-redemption service (every 1 minute)...",
    );
    console.log("[Redeemer] Starting price updater (every 30 seconds)...");
    this.isRunning = true;

    // Run initial check after 30 seconds (let other services stabilize)
    setTimeout(() => {
      if (this.isRunning) {
        this.checkForRedeemable();
      }
    }, 30 * 1000);

    // Then check every 1 minute for redemptions
    this.redeemIntervalId = setInterval(() => {
      if (this.isRunning) {
        this.checkForRedeemable();
      }
    }, this.REDEEM_CHECK_INTERVAL_MS);

    // Update prices every 30 seconds
    this.priceIntervalId = setInterval(() => {
      if (this.isRunning) {
        this.updateOpenPositionPrices();
      }
    }, this.PRICE_UPDATE_INTERVAL_MS);

    // Periodic hygiene: close phantom DB "open" positions that are no longer in wallet holdings (LIVE only)
    this.reconcileIntervalId = setInterval(async () => {
      if (!this.isRunning) return;
      const dryRunMode = await this.getSystemState("dry_run_mode");
      if (dryRunMode) return;

      try {
        const reconciler = getReconciliationService();
        const result = await reconciler.autoCloseMissingOnChain();
        if (result.closed > 0) {
          console.log(
            `[Redeemer] Reconcile hygiene closed ${result.closed} phantom open position group(s)`,
          );
        }
      } catch (err) {
        console.warn("[Redeemer] Reconcile hygiene failed:", err);
      }
    }, this.RECONCILE_HYGIENE_INTERVAL_MS);

    // Run initial price update after 10 seconds
    setTimeout(() => {
      if (this.isRunning) {
        this.updateOpenPositionPrices();
      }
    }, 10 * 1000);

    console.log(
      "[Redeemer] Started - redemptions every 1 min, prices every 30 sec",
    );
  }

  /**
   * Stop the service
   */
  async stop(): Promise<void> {
    if (!this.isRunning) return;

    console.log("[Redeemer] Stopping...");
    this.isRunning = false;

    if (this.redeemIntervalId) {
      clearInterval(this.redeemIntervalId);
      this.redeemIntervalId = null;
    }

    if (this.priceIntervalId) {
      clearInterval(this.priceIntervalId);
      this.priceIntervalId = null;
    }

    if (this.reconcileIntervalId) {
      clearInterval(this.reconcileIntervalId);
      this.reconcileIntervalId = null;
    }

    console.log("[Redeemer] Stopped");
  }

  /**
   * Update prices and unrealized P/L for all open positions
   * In live mode: fetches real prices from Polymarket API
   * In dry run mode: uses lastPrice from when trade was executed (no API calls)
   */
  async updateOpenPositionPrices(): Promise<{
    updated: number;
    errors: number;
  }> {
    const openPositions = await db
      .select()
      .from(positions)
      .where(eq(positions.isOpen, true));

    if (openPositions.length === 0) {
      return { updated: 0, errors: 0 };
    }

    // Check if we're in dry run mode
    const dryRunMode = await this.getSystemState("dry_run_mode");

    let updated = 0;
    let errors = 0;

    const useLivePrices =
      !dryRunMode || config.safety.dryRunLivePrices === true;
    const isLiveMode = !dryRunMode;
    let shouldTriggerRedeemCheck = false;

    if (!useLivePrices) {
      // Dry run without live prices: calculate unrealized P/L from existing lastPrice
      for (const position of openPositions) {
        if (!position.lastPrice) continue;

        try {
          const currentPrice = parseFloat(position.lastPrice);
          const entryPrice = parseFloat(position.averageEntryPrice);
          const size = parseFloat(position.size);
          const unrealizedPnl = (currentPrice - entryPrice) * size;

          await db
            .update(positions)
            .set({
              unrealizedPnl: unrealizedPnl.toFixed(8),
              updatedAt: new Date(),
            })
            .where(eq(positions.id, position.id));

          updated++;
        } catch (error) {
          errors++;
        }
      }

      if (updated > 0) {
        console.log(
          `[Redeemer] Updated unrealized P/L for ${updated} dry-run positions`,
        );
      }
      return { updated, errors };
    }

    // Live (or dry-run live pricing): fetch real prices from Polymarket API
    const outcomeIds = [...new Set(openPositions.map((p) => p.outcomeId))];
    const priceMap = new Map<string, number>();

    console.log(
      `[Redeemer] Fetching prices for ${outcomeIds.length} unique outcomes...`,
    );

    for (const outcomeId of outcomeIds) {
      try {
        const priceStr = await this.client.getPrice(outcomeId);
        if (priceStr !== null) {
          priceMap.set(outcomeId, parseFloat(priceStr));
        }
      } catch (error) {
        // Silently continue - some prices may fail
      }
    }

    console.log(
      `[Redeemer] Got ${priceMap.size} prices out of ${outcomeIds.length} outcomes`,
    );

    // Update each position with new price and unrealized P/L
    for (const position of openPositions) {
      const currentPrice = priceMap.get(position.outcomeId);

      if (currentPrice === undefined) {
        // If we can't fetch a live price but lastPrice is already at 0/1, close it anyway.
        if (position.lastPrice) {
          const cachedPrice = parseFloat(position.lastPrice);
          if (cachedPrice < 0.001 || cachedPrice > 0.999) {
            const outcomeHint = cachedPrice > 0.999 ? "WINNER" : "LOSER";
            console.log(
              `[Redeemer] Closing ${outcomeHint} by cached price for ${position.marketQuestion?.slice(0, 40)}... (price=${cachedPrice})`,
            );
            if (isLiveMode) {
              shouldTriggerRedeemCheck = true;
            } else {
              if (cachedPrice > 0.999) {
                await this.closeWinningPosition(position);
              } else {
                await this.closeLosingPosition(position);
              }
            }
          }
        }
        continue; // No live price available for this outcome
      }

      // If price is near 0 or 1, close immediately to free slots.
      // This avoids long-lived "stuck" positions sitting at 0/1.
      if (currentPrice < 0.001 || currentPrice > 0.999) {
        const outcomeHint = currentPrice > 0.999 ? "WINNER" : "LOSER";
        console.log(
          `[Redeemer] Closing ${outcomeHint} by price for ${position.marketQuestion?.slice(0, 40)}... (price=${currentPrice})`,
        );
        if (isLiveMode) {
          shouldTriggerRedeemCheck = true;
        } else {
          if (currentPrice > 0.999) {
            await this.closeWinningPosition(position);
          } else {
            await this.closeLosingPosition(position);
          }
          continue;
        }
      }

      // If DB lastPrice is already settled at 0/1, close regardless of live price.
      if (position.lastPrice) {
        const cachedPrice = parseFloat(position.lastPrice);
        if (cachedPrice < 0.001 || cachedPrice > 0.999) {
          const outcomeHint = cachedPrice > 0.999 ? "WINNER" : "LOSER";
          console.log(
            `[Redeemer] Closing ${outcomeHint} by cached price for ${position.marketQuestion?.slice(0, 40)}... (price=${cachedPrice})`,
          );
          if (isLiveMode) {
            shouldTriggerRedeemCheck = true;
          } else {
            if (cachedPrice > 0.999) {
              await this.closeWinningPosition(position);
            } else {
              await this.closeLosingPosition(position);
            }
            continue;
          }
        }
      }

      try {
        // Unrealized P/L = (Current Price - Avg Entry Price) * Size
        const entryPrice = parseFloat(position.averageEntryPrice);
        const size = parseFloat(position.size);
        const unrealizedPnl = (currentPrice - entryPrice) * size;

        await db
          .update(positions)
          .set({
            lastPrice: String(currentPrice),
            unrealizedPnl: unrealizedPnl.toFixed(8),
            updatedAt: new Date(),
          })
          .where(eq(positions.id, position.id));

        updated++;
      } catch (error) {
        errors++;
      }
    }

    if (updated > 0) {
      console.log(`[Redeemer] Updated prices for ${updated} positions`);
    }

    if (isLiveMode && shouldTriggerRedeemCheck && !this.redeemCheckInProgress) {
      this.redeemCheckInProgress = true;
      this.checkForRedeemable()
        .catch((error) => {
          console.warn("[Redeemer] Immediate redeem check failed:", error);
        })
        .finally(() => {
          this.redeemCheckInProgress = false;
        });
    }

    return { updated, errors };
  }

  /**
   * Manually trigger a check (can be called from API)
   * This checks both database positions AND actual wallet positions on Polymarket
   */
  async checkForRedeemable(): Promise<{
    checked: number;
    redeemed: number;
    errors: number;
  }> {
    console.log("[Redeemer] Checking for redeemable positions...");

    // Check kill switch
    const killSwitch = await this.getSystemState("kill_switch_active");
    if (killSwitch === true) {
      // Kill switch should not block redemptions (exits/redeems are safety actions).
      console.log(
        "[Redeemer] Kill switch active, continuing redemption check (BUYs are halted, redemptions allowed)",
      );
    }

    const dryRunMode = await this.getSystemState("dry_run_mode");

    let checked = 0;
    let redeemed = 0;
    let errors = 0;

    // PART 1: Check database positions (legacy behavior)
    const openPositions = await db
      .select()
      .from(positions)
      .where(eq(positions.isOpen, true));

    if (openPositions.length > 0) {
      console.log(
        `[Redeemer] Checking ${openPositions.length} database positions...`,
      );

      for (const position of openPositions) {
        try {
          checked++;

          // First, check if position price indicates resolution (price at $0.99+ or $0.01-)
          // This can detect resolved markets faster than waiting for API to mark them resolved
          const currentPrice = parseFloat(position.lastPrice || "0.5");
          const priceIndicatesWinner = currentPrice >= 0.99;
          const priceIndicatesLoser = currentPrice <= 0.01;

          // Check if market has resolved - pass outcomeId for more reliable API query
          const marketInfo = await this.client.getMarketResolution(
            position.marketId,
            position.outcomeId,
          );

          // If market is officially resolved, use that info
          if (marketInfo.resolved) {
            const isWinner = this.checkWinningOutcome(
              position.outcomeId,
              marketInfo.winningOutcome,
            );

            if (!isWinner) {
              console.log(
                `[Redeemer] Position ${position.id} lost (market resolved to different outcome)`,
              );
              await this.closeLosingPosition(position);
              continue;
            }

            // We won! Try on-chain redemption
            console.log(
              `[Redeemer] Position ${position.id} WON! Redeeming ${position.size} shares...`,
            );

            const result = await this.redeemPosition(position, marketInfo);

            if (result.success) {
              redeemed++;
              console.log(
                `[Redeemer] Successfully redeemed position ${position.id}`,
              );
            } else {
              errors++;
              console.error(
                `[Redeemer] Failed to redeem position ${position.id}`,
              );
            }
          }
          // If market not officially resolved but price indicates winner ($0.99+)
          else if (priceIndicatesWinner) {
            console.log(
              `[Redeemer] Position ${position.id} price at $${currentPrice.toFixed(2)} - treating as winner (market not yet officially resolved)`,
            );

            const result = await this.redeemPosition(position, marketInfo);

            if (result.success) {
              redeemed++;
              console.log(
                `[Redeemer] Successfully redeemed position ${position.id} (price-based)`,
              );
            } else {
              errors++;
              console.error(
                `[Redeemer] Failed to redeem position ${position.id}`,
              );
            }
          }
          // If market not officially resolved but price indicates loser ($0.01-)
          else if (priceIndicatesLoser) {
            console.log(
              `[Redeemer] Position ${position.id} price at $${currentPrice.toFixed(2)} - treating as loser (market not yet officially resolved)`,
            );
            await this.closeLosingPosition(position);
          }
          // Otherwise, market not resolved and price not at extremes - skip
          else {
            continue;
          }
        } catch (error) {
          errors++;
          console.error(
            `[Redeemer] Error checking position ${position.id}:`,
            error,
          );
        }

        // Small delay between API calls to be nice to rate limiter
        await this.delay(500);
      }
    }

    // PART 2: Check actual wallet positions on Polymarket (catches positions not in DB)
    if (!dryRunMode) {
      try {
        console.log(
          "[Redeemer] Checking actual wallet positions on Polymarket...",
        );
        const onChainRedeemer = getOnChainRedeemerService();
        const walletResult = await onChainRedeemer.redeemAllWinningPositions();

        checked += walletResult.totalChecked;
        redeemed += walletResult.totalRedeemed;

        if (walletResult.totalRedeemed > 0) {
          console.log(
            `[Redeemer] On-chain redemption: ${walletResult.totalRedeemed} positions, $${walletResult.totalUsdcRedeemed.toFixed(2)} USDC`,
          );
        }
      } catch (error) {
        console.error("[Redeemer] Error during on-chain redemption:", error);
        errors++;
      }
    }

    console.log(
      `[Redeemer] Check complete: ${checked} checked, ${redeemed} redeemed, ${errors} errors`,
    );

    return { checked, redeemed, errors };
  }

  /**
   * Check if our outcome is the winning one
   */
  private checkWinningOutcome(
    ourOutcomeId: string,
    winningOutcome: string | null,
  ): boolean {
    if (!winningOutcome) return false;
    return ourOutcomeId === winningOutcome;
  }

  /**
   * Redeem a winning position
   * Uses on-chain redemption via CTF contract (not the broken API)
   */
  private async redeemPosition(
    position: typeof positions.$inferSelect,
    _marketInfo: { conditionId?: string },
  ): Promise<{ success: boolean }> {
    try {
      // Calculate P/L: For winning position, payout = size (at price $1)
      const size = toDecimal(position.size);
      const avgEntry = toDecimal(position.averageEntryPrice);
      const payout = size; // Winner pays $1 per share
      const realizedPnl = payout.minus(size.times(avgEntry)); // payout - cost

      const dryRunMode = await this.getSystemState("dry_run_mode");
      if (dryRunMode) {
        // Credit the simulated wallet: winner gets $1/share back
        const payoutAmount = size.toNumber();
        await getSystemService().adjustSimulatedWalletBalance(
          payoutAmount,
          `redeem-winner:${position.id}`,
        );
        console.log(
          `[Redeemer] DRY RUN - Redeemed: ${position.size} shares, payout: $${payoutAmount.toFixed(2)}, P/L: $${realizedPnl.toFixed(2)}`,
        );
      } else {
        // Use on-chain redemption via CTF contract
        // Determine outcome index from outcome ID
        // For positions tracked in our DB, we need to figure out the outcomeIndex
        // The on-chain redeemer will handle this when we call redeemAllWinningPositions
        // For individual position redemption, we just mark as closed and let the
        // batch redemption handle the actual on-chain tx
        console.log(`[Redeemer] Position ${position.id} marked for redemption`);
      }

      // Update position as closed in database
      await db
        .update(positions)
        .set({
          isOpen: false,
          // Preserve size/cost/avg entry as a snapshot for closed-positions reporting.
          // Only unrealized P/L should be zeroed when closing.
          unrealizedPnl: "0",
          lastPrice: "1.00000000",
          realizedPnl: toDecimal(position.realizedPnl)
            .plus(realizedPnl)
            .toFixed(8),
          closedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(positions.id, position.id));

      // Note: We don't record auto-redemptions in executed_trades since they don't have
      // corresponding execution_intents. The position update with realizedPnl is sufficient.
      console.log(
        `[Redeemer] Position ${position.id} closed as WINNER, P/L: $${realizedPnl.toFixed(2)}`,
      );

      return { success: true };
    } catch (error) {
      console.error(`[Redeemer] Error redeeming position:`, error);
      return { success: false };
    }
  }

  /**
   * Close a winning position (payout = size at $1 per share)
   * Sets final price to 1.0 for accurate P/L display
   */
  private async closeWinningPosition(
    position: typeof positions.$inferSelect,
  ): Promise<void> {
    const size = toDecimal(position.size);
    const avgEntry = toDecimal(position.averageEntryPrice);
    const cost = size.times(avgEntry);
    const payout = size; // Winner pays $1 per share
    const profit = payout.minus(cost);

    await db
      .update(positions)
      .set({
        isOpen: false,
        lastPrice: "1.00000000", // Winners settle at $1
        unrealizedPnl: "0", // No longer unrealized
        realizedPnl: toDecimal(position.realizedPnl).plus(profit).toFixed(8),
        closedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(positions.id, position.id));

    // In dry run mode, credit the simulated wallet with the winner payout ($1/share)
    const dryRunMode = await this.getSystemState("dry_run_mode");
    if (dryRunMode) {
      const payoutAmount = size.toNumber();
      await getSystemService().adjustSimulatedWalletBalance(
        payoutAmount,
        `close-winner:${position.id}`,
      );
    }

    console.log(
      `[Redeemer] Closed winning position ${position.id}, profit: $${profit.toFixed(2)}`,
    );
  }

  /**
   * Close a losing position (no payout)
   * Sets final price to 0.0 for accurate P/L display
   */
  private async closeLosingPosition(
    position: typeof positions.$inferSelect,
  ): Promise<void> {
    const size = toDecimal(position.size);
    const avgEntry = toDecimal(position.averageEntryPrice);
    const loss = size.times(avgEntry).negated(); // Lost our entire cost

    await db
      .update(positions)
      .set({
        isOpen: false,
        lastPrice: "0.00000000", // Losers settle at $0
        unrealizedPnl: "0", // No longer unrealized
        realizedPnl: toDecimal(position.realizedPnl).plus(loss).toFixed(8),
        closedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(positions.id, position.id));

    console.log(
      `[Redeemer] Closed losing position ${position.id}, loss: $${loss.toFixed(2)}`,
    );
  }

  /**
   * Get system state value
   */
  private async getSystemState(key: string): Promise<unknown> {
    const result = await db
      .select()
      .from(systemState)
      .where(eq(systemState.key, key))
      .limit(1);

    return result[0]?.value;
  }

  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}

// Singleton instance
let redeemerInstance: RedeemerService | null = null;

export function getRedeemerService(): RedeemerService {
  if (!redeemerInstance) {
    redeemerInstance = new RedeemerService();
  }
  return redeemerInstance;
}
