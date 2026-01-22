/**
 * Reconciliation Service
 *
 * Compares database positions with actual on-chain Polymarket holdings
 * to ensure accurate tracking and detect discrepancies.
 */

import { db } from "../db/index.js";
import { positions } from "../db/schema.js";
import { eq, and } from "drizzle-orm";
import { getOnChainRedeemerService } from "./onchain-redeemer.js";
import { config } from "../config/index.js";

export interface ReconciliationResult {
  timestamp: Date;
  onChainPositions: number;
  databasePositions: number;
  matched: number;
  missingInDb: PositionDiscrepancy[];
  missingOnChain: PositionDiscrepancy[];
  valueMismatch: PositionDiscrepancy[];
  summary: {
    onChainValue: number;
    databaseValue: number;
    walletBalance: number;
    totalOnChain: number;
    totalDatabase: number;
    discrepancy: number;
  };
}

export interface PositionDiscrepancy {
  conditionId: string;
  title: string;
  // Polymarket Data API `asset` (outcome token id). Corresponds to our DB `positions.outcomeId`.
  outcomeId?: string;
  outcome: string;
  onChainShares?: number;
  onChainValue?: number;
  databaseShares?: number;
  databaseValue?: number;
  issue: string;
}

export class ReconciliationService {
  /**
   * Run a full reconciliation between database and on-chain positions
   */
  async reconcile(): Promise<ReconciliationResult> {
    console.log("[Reconciliation] Starting reconciliation...");

    const result: ReconciliationResult = {
      timestamp: new Date(),
      onChainPositions: 0,
      databasePositions: 0,
      matched: 0,
      missingInDb: [],
      missingOnChain: [],
      valueMismatch: [],
      summary: {
        onChainValue: 0,
        databaseValue: 0,
        walletBalance: 0,
        totalOnChain: 0,
        totalDatabase: 0,
        discrepancy: 0,
      },
    };

    try {
      // Get on-chain positions from Polymarket
      const onChainRedeemer = getOnChainRedeemerService();
      // IMPORTANT: reconcile must compare against *all* wallet positions, not only redeemable winners.
      const onChainPositions = await onChainRedeemer.fetchWalletPositions();

      // Get wallet balance
      result.summary.walletBalance = await onChainRedeemer.getUsdcBalance();

      // Get database positions
      const dbPositions = await db
        .select()
        .from(positions)
        .where(eq(positions.isOpen, true));

      result.onChainPositions = onChainPositions.length;
      result.databasePositions = dbPositions.length;

      // Build maps for comparison
      const onChainMap = new Map<string, (typeof onChainPositions)[0]>();
      for (const pos of onChainPositions) {
        // Key by conditionId + asset (outcome token id) for uniqueness
        const key = `${pos.conditionId}-${pos.asset}`;
        onChainMap.set(key, pos);
        result.summary.onChainValue += pos.size * pos.curPrice;
      }

      // Aggregate DB positions by (marketId,outcomeId) since holdings are in one wallet but
      // positions are tracked per watchedAddress for attribution.
      const dbMap = new Map<
        string,
        {
          marketId: string;
          outcomeId: string;
          marketQuestion: string | null;
          outcomeName: string | null;
          totalSize: number;
          lastPrice: number;
          databaseValue: number;
        }
      >();
      for (const pos of dbPositions) {
        const key = `${pos.marketId}-${pos.outcomeId}`;
        const size = parseFloat(pos.size);
        const lastPrice = parseFloat(pos.lastPrice || "0");
        const value = size * lastPrice;

        const existing = dbMap.get(key);
        if (!existing) {
          dbMap.set(key, {
            marketId: pos.marketId,
            outcomeId: pos.outcomeId,
            marketQuestion: pos.marketQuestion ?? null,
            outcomeName: pos.outcomeName ?? null,
            totalSize: size,
            lastPrice,
            databaseValue: value,
          });
        } else {
          existing.totalSize += size;
          if (existing.lastPrice === 0 && lastPrice !== 0)
            existing.lastPrice = lastPrice;
          existing.databaseValue += value;
        }

        result.summary.databaseValue += value;
      }

      // Check for positions missing in database
      for (const [key, onChainPos] of onChainMap) {
        const dbMatch = dbMap.get(key);

        if (!dbMatch) {
          result.missingInDb.push({
            conditionId: onChainPos.conditionId,
            title: onChainPos.title,
            outcomeId: onChainPos.asset,
            outcome: onChainPos.outcome,
            onChainShares: onChainPos.size,
            onChainValue: onChainPos.size * onChainPos.curPrice,
            issue: "Position exists on Polymarket but not tracked in database",
          });
        } else {
          // Check for value mismatch
          const shareDiff = Math.abs(onChainPos.size - dbMatch.totalSize);

          if (shareDiff > 0.01) {
            result.valueMismatch.push({
              conditionId: onChainPos.conditionId,
              title: onChainPos.title,
              outcomeId: onChainPos.asset,
              outcome: onChainPos.outcome,
              onChainShares: onChainPos.size,
              databaseShares: dbMatch.totalSize,
              issue: `Share count mismatch: on-chain ${onChainPos.size.toFixed(2)} vs db ${dbMatch.totalSize.toFixed(2)}`,
            });
          } else {
            result.matched++;
          }
        }
      }

      // Check for positions in DB but not on-chain (might be resolved)
      for (const [key, dbAgg] of dbMap) {
        const onChainMatch = onChainMap.get(key);

        if (!onChainMatch) {
          result.missingOnChain.push({
            conditionId: dbAgg.marketId,
            title: dbAgg.marketQuestion || "Unknown",
            outcomeId: dbAgg.outcomeId,
            outcome: dbAgg.outcomeName || "Unknown",
            databaseShares: dbAgg.totalSize,
            databaseValue: dbAgg.databaseValue,
            issue:
              "Position in database but not found on Polymarket (may be resolved)",
          });
        }
      }

      // Calculate totals
      result.summary.totalOnChain =
        result.summary.walletBalance + result.summary.onChainValue;
      result.summary.totalDatabase =
        result.summary.walletBalance + result.summary.databaseValue;
      result.summary.discrepancy =
        result.summary.totalOnChain - result.summary.totalDatabase;

      console.log(
        `[Reconciliation] Complete: ${result.matched} matched, ${result.missingInDb.length} missing in DB, ${result.missingOnChain.length} missing on-chain`,
      );

      return result;
    } catch (error) {
      console.error("[Reconciliation] Error:", error);
      throw error;
    }
  }

  /**
   * Auto-fix discrepancies by importing missing positions
   */
  async autoFix(reconcileResult: ReconciliationResult): Promise<{
    imported: number;
    closed: number;
    errors: string[];
  }> {
    const result = { imported: 0, closed: 0, errors: [] as string[] };

    // Import positions missing in database
    for (const missing of reconcileResult.missingInDb) {
      try {
        // Importing is only safe if we have exactly 1 active watched address (otherwise attribution is ambiguous)
        const { watchedAddresses } = await import("../db/schema.js");
        const activeAddrs = await db
          .select()
          .from(watchedAddresses)
          .where(eq(watchedAddresses.isActive, true));

        if (activeAddrs.length !== 1) {
          result.errors.push(
            `Cannot import ${missing.title}: ambiguous attribution (${activeAddrs.length} active watched addresses)`,
          );
          continue;
        }

        const defaultAddr = activeAddrs[0];

        await db.insert(positions).values({
          watchedAddressId: defaultAddr.id,
          marketId: missing.conditionId,
          marketQuestion: missing.title,
          outcomeName: missing.outcome,
          outcomeId: missing.outcomeId || missing.conditionId,
          size: String(missing.onChainShares || 0),
          averageEntryPrice: "0", // Unknown - will be marked
          totalCost: "0", // Unknown
          lastPrice: String(
            (missing.onChainValue || 0) / (missing.onChainShares || 1),
          ),
          isOpen: true,
        });

        result.imported++;
        console.log(
          `[Reconciliation] Imported missing position: ${missing.title}`,
        );
      } catch (error: any) {
        result.errors.push(
          `Failed to import ${missing.title}: ${error.message}`,
        );
      }
    }

    // Close positions that don't exist on-chain (likely resolved)
    for (const missing of reconcileResult.missingOnChain) {
      try {
        if (!missing.outcomeId) {
          result.errors.push(
            `Cannot close ${missing.title}: missing outcomeId (unsafe)`,
          );
          continue;
        }

        await db
          .update(positions)
          .set({
            isOpen: false,
            closedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(positions.isOpen, true),
              eq(positions.marketId, missing.conditionId),
              eq(positions.outcomeId, missing.outcomeId),
            ),
          );

        result.closed++;
        console.log(`[Reconciliation] Closed stale position: ${missing.title}`);
      } catch (error: any) {
        result.errors.push(
          `Failed to close ${missing.title}: ${error.message}`,
        );
      }
    }

    return result;
  }

  /**
   * Lightweight hygiene: close any DB "open" positions that are not present in Polymarket holdings.
   * This prevents phantom "open" positions from lingering if trades were executed outside the bot
   * or prior SELLs never actually filled.
   *
   * NOTE: This intentionally does NOT import missing-on-chain positions (attribution is ambiguous).
   */
  async autoCloseMissingOnChain(): Promise<{
    closed: number;
    missingOnChain: number;
    errors: string[];
  }> {
    const reconcileResult = await this.reconcile();
    const result = {
      closed: 0,
      missingOnChain: reconcileResult.missingOnChain.length,
      errors: [] as string[],
    };

    for (const missing of reconcileResult.missingOnChain) {
      try {
        if (!missing.outcomeId) {
          result.errors.push(
            `Cannot close ${missing.title}: missing outcomeId (unsafe)`,
          );
          continue;
        }

        await db
          .update(positions)
          .set({
            isOpen: false,
            closedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(positions.isOpen, true),
              eq(positions.marketId, missing.conditionId),
              eq(positions.outcomeId, missing.outcomeId),
            ),
          );

        result.closed++;
      } catch (error: any) {
        result.errors.push(
          `Failed to close ${missing.title}: ${error.message}`,
        );
      }
    }

    return result;
  }
}

// Singleton
let instance: ReconciliationService | null = null;

export function getReconciliationService(): ReconciliationService {
  if (!instance) {
    instance = new ReconciliationService();
  }
  return instance;
}
