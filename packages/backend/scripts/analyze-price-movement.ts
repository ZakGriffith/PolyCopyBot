/**
 * Analyze Price Movement Between Whale Trade and Our Execution
 *
 * This extracts REAL latency slippage from dry-run data where:
 * - requestedPrice = whale's execution price
 * - executedPrice = live market price when we would execute (DRY_RUN_LIVE_PRICES=true)
 *
 * The difference shows how much prices move before we can copy the trade.
 */

import { db } from "../src/db/index.js";
import { executedTrades } from "../src/db/schema.js";
import { desc } from "drizzle-orm";
import Decimal from "decimal.js";

interface PriceMovement {
  side: string;
  requestedPrice: number;
  executedPrice: number;
  tradeValueUsd: number;
  movementPct: number; // positive = price went up, negative = price went down
  isUnfavorable: boolean; // true if movement hurts us
}

async function analyzePriceMovement() {
  console.log("=".repeat(80));
  console.log("PRICE MOVEMENT ANALYSIS: Whale Trade → Our Execution");
  console.log("=".repeat(80));
  console.log();

  const trades = await db
    .select({
      side: executedTrades.side,
      requestedPrice: executedTrades.requestedPrice,
      executedPrice: executedTrades.executedPrice,
      requestedSize: executedTrades.requestedSize,
      executedSize: executedTrades.executedSize,
    })
    .from(executedTrades)
    .orderBy(desc(executedTrades.createdAt));

  const movements: PriceMovement[] = [];

  for (const trade of trades) {
    if (!trade.executedPrice || !trade.requestedPrice) continue;

    const reqPrice = parseFloat(trade.requestedPrice);
    const execPrice = parseFloat(trade.executedPrice);
    const reqSize = parseFloat(trade.requestedSize);

    if (reqPrice === 0) continue;

    const movementPct = ((execPrice - reqPrice) / reqPrice) * 100;
    const tradeValueUsd = reqPrice * reqSize;

    // Unfavorable movement:
    // - BUY: price went UP (we pay more)
    // - SELL: price went DOWN (we receive less)
    const isUnfavorable =
      (trade.side === "BUY" && movementPct > 0) ||
      (trade.side === "SELL" && movementPct < 0);

    movements.push({
      side: trade.side,
      requestedPrice: reqPrice,
      executedPrice: execPrice,
      tradeValueUsd,
      movementPct,
      isUnfavorable,
    });
  }

  console.log(`Analyzed ${movements.length} trades with price data\n`);

  // ============================================================================
  // OVERALL STATISTICS
  // ============================================================================
  const allMovements = movements.map((m) => m.movementPct);
  const absMovements = movements.map((m) => Math.abs(m.movementPct));

  const avgMovement =
    allMovements.reduce((a, b) => a + b, 0) / allMovements.length;
  const avgAbsMovement =
    absMovements.reduce((a, b) => a + b, 0) / absMovements.length;
  const maxAbsMovement = Math.max(...absMovements);
  const medianAbsMovement = absMovements.sort((a, b) => a - b)[
    Math.floor(absMovements.length / 2)
  ];

  // Percentiles
  const sorted = [...absMovements].sort((a, b) => a - b);
  const p50 = sorted[Math.floor(sorted.length * 0.5)];
  const p75 = sorted[Math.floor(sorted.length * 0.75)];
  const p90 = sorted[Math.floor(sorted.length * 0.9)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const p99 = sorted[Math.floor(sorted.length * 0.99)];

  console.log("📊 OVERALL PRICE MOVEMENT STATISTICS");
  console.log("-".repeat(60));
  console.log(
    `  Average movement: ${avgMovement >= 0 ? "+" : ""}${avgMovement.toFixed(3)}%`,
  );
  console.log(`  Average |movement|: ${avgAbsMovement.toFixed(3)}%`);
  console.log(`  Median |movement|: ${medianAbsMovement.toFixed(3)}%`);
  console.log(`  Max |movement|: ${maxAbsMovement.toFixed(3)}%`);
  console.log();
  console.log("  Percentiles (absolute movement):");
  console.log(`    50th: ${p50?.toFixed(3)}%`);
  console.log(`    75th: ${p75?.toFixed(3)}%`);
  console.log(`    90th: ${p90?.toFixed(3)}%`);
  console.log(`    95th: ${p95?.toFixed(3)}%`);
  console.log(`    99th: ${p99?.toFixed(3)}%`);

  // ============================================================================
  // BY SIDE (BUY vs SELL)
  // ============================================================================
  console.log("\n");
  console.log("📊 BREAKDOWN BY SIDE");
  console.log("-".repeat(60));

  for (const side of ["BUY", "SELL"]) {
    const sideTrades = movements.filter((m) => m.side === side);
    if (sideTrades.length === 0) continue;

    const sideMovements = sideTrades.map((m) => m.movementPct);
    const sideAbs = sideTrades.map((m) => Math.abs(m.movementPct));
    const unfavorable = sideTrades.filter((m) => m.isUnfavorable);
    const unfavorablePct = (unfavorable.length / sideTrades.length) * 100;

    const avgMove =
      sideMovements.reduce((a, b) => a + b, 0) / sideMovements.length;
    const avgAbs = sideAbs.reduce((a, b) => a + b, 0) / sideAbs.length;

    // Average unfavorable movement (when it hurts us)
    const unfavorableMovements = unfavorable.map((m) =>
      Math.abs(m.movementPct),
    );
    const avgUnfavorable =
      unfavorableMovements.length > 0
        ? unfavorableMovements.reduce((a, b) => a + b, 0) /
          unfavorableMovements.length
        : 0;

    console.log(`\n  ${side} trades: ${sideTrades.length}`);
    console.log(
      `    Average movement: ${avgMove >= 0 ? "+" : ""}${avgMove.toFixed(3)}%`,
    );
    console.log(`    Average |movement|: ${avgAbs.toFixed(3)}%`);
    console.log(
      `    Unfavorable moves: ${unfavorable.length} (${unfavorablePct.toFixed(1)}%)`,
    );
    console.log(`    Avg unfavorable move: ${avgUnfavorable.toFixed(3)}%`);
  }

  // ============================================================================
  // BY TRADE SIZE
  // ============================================================================
  console.log("\n");
  console.log("📊 BREAKDOWN BY TRADE SIZE");
  console.log("-".repeat(60));

  const sizeBuckets = [
    { name: "< $5", min: 0, max: 5 },
    { name: "$5 - $20", min: 5, max: 20 },
    { name: "$20 - $50", min: 20, max: 50 },
    { name: "$50 - $100", min: 50, max: 100 },
    { name: "> $100", min: 100, max: Infinity },
  ];

  for (const bucket of sizeBuckets) {
    const bucketTrades = movements.filter(
      (m) => m.tradeValueUsd >= bucket.min && m.tradeValueUsd < bucket.max,
    );
    if (bucketTrades.length === 0) continue;

    const bucketAbs = bucketTrades.map((m) => Math.abs(m.movementPct));
    const avgAbs = bucketAbs.reduce((a, b) => a + b, 0) / bucketAbs.length;
    const unfavorable = bucketTrades.filter((m) => m.isUnfavorable);
    const unfavorablePct = (unfavorable.length / bucketTrades.length) * 100;

    console.log(`  ${bucket.name}: ${bucketTrades.length} trades`);
    console.log(
      `    Avg |movement|: ${avgAbs.toFixed(3)}%, Unfavorable: ${unfavorablePct.toFixed(1)}%`,
    );
  }

  // ============================================================================
  // DISTRIBUTION
  // ============================================================================
  console.log("\n");
  console.log("📊 MOVEMENT DISTRIBUTION");
  console.log("-".repeat(60));

  const ranges = [
    { name: "< 1%", min: 0, max: 1 },
    { name: "1% - 2%", min: 1, max: 2 },
    { name: "2% - 5%", min: 2, max: 5 },
    { name: "5% - 10%", min: 5, max: 10 },
    { name: "10% - 20%", min: 10, max: 20 },
    { name: "> 20%", min: 20, max: Infinity },
  ];

  for (const range of ranges) {
    const count = absMovements.filter(
      (m) => m >= range.min && m < range.max,
    ).length;
    const pct = (count / absMovements.length) * 100;
    const bar = "█".repeat(Math.round(pct / 2));
    console.log(
      `  ${range.name.padEnd(10)} ${count.toString().padStart(4)} (${pct.toFixed(1).padStart(5)}%) ${bar}`,
    );
  }

  // ============================================================================
  // IMPACT ON P/L
  // ============================================================================
  console.log("\n");
  console.log("💰 ESTIMATED P/L IMPACT FROM PRICE MOVEMENT");
  console.log("-".repeat(60));

  let totalUnfavorableImpact = 0;
  let totalFavorableImpact = 0;

  for (const m of movements) {
    const impact = m.tradeValueUsd * (m.movementPct / 100);
    if (m.isUnfavorable) {
      totalUnfavorableImpact += Math.abs(impact);
    } else {
      totalFavorableImpact += Math.abs(impact);
    }
  }

  const netImpact = totalFavorableImpact - totalUnfavorableImpact;

  console.log(
    `  Total unfavorable impact: -$${totalUnfavorableImpact.toFixed(2)}`,
  );
  console.log(`  Total favorable impact: +$${totalFavorableImpact.toFixed(2)}`);
  console.log(
    `  Net impact: ${netImpact >= 0 ? "+" : ""}$${netImpact.toFixed(2)}`,
  );

  const totalTradeValue = movements.reduce(
    (sum, m) => sum + m.tradeValueUsd,
    0,
  );
  const impactPct = (Math.abs(netImpact) / totalTradeValue) * 100;
  console.log(`  As % of total traded: ${impactPct.toFixed(3)}%`);

  // ============================================================================
  // RECOMMENDATIONS
  // ============================================================================
  console.log("\n");
  console.log("🎯 RECOMMENDATIONS FOR DRY-RUN CALIBRATION");
  console.log("=".repeat(80));
  console.log();
  console.log("Based on your ACTUAL price movement data:");
  console.log();
  console.log(`  1. SLIPPAGE SIMULATION:`);
  console.log(
    `     - Use median (${medianAbsMovement?.toFixed(2)}%) for typical trades`,
  );
  console.log(
    `     - Use 90th percentile (${p90?.toFixed(2)}%) for conservative estimate`,
  );
  console.log(
    `     - Use 95th percentile (${p95?.toFixed(2)}%) for worst-case planning`,
  );
  console.log();

  const unfavorableRate =
    movements.filter((m) => m.isUnfavorable).length / movements.length;
  console.log(`  2. UNFAVORABLE MOVEMENT RATE:`);
  console.log(
    `     - ${(unfavorableRate * 100).toFixed(1)}% of trades have price move against us`,
  );
  console.log(
    `     - This is ${unfavorableRate > 0.5 ? "ABOVE" : "BELOW"} random chance (50%)`,
  );
  console.log();

  console.log(`  3. FILL RATE SIMULATION:`);
  console.log(`     - Your dry-run currently assumes 100% fill`);
  console.log(
    `     - Conservative estimate: 90-95% fill rate for limit orders`,
  );
  console.log(`     - Aggressive estimate: 85-90% for fast-moving markets`);

  process.exit(0);
}

analyzePriceMovement().catch(console.error);
