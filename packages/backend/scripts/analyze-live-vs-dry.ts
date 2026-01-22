/**
 * Analyze Live vs Dry Run Trade Performance
 *
 * This script extracts real slippage and fill rate data from your live trades
 * to calibrate the dry run simulation for more realistic results.
 *
 * Run: npx tsx scripts/analyze-live-vs-dry.ts
 */

import { db } from "../src/db/index.js";
import { executedTrades, executionIntents } from "../src/db/schema.js";
import { sql, eq, and, isNotNull, ne } from "drizzle-orm";
import Decimal from "decimal.js";

interface TradeAnalysis {
  id: string;
  side: string;
  status: string;
  requestedPrice: string;
  executedPrice: string | null;
  requestedSize: string;
  executedSize: string | null;
  slippage: string | null;
  requestedValueUsd: number;
  executedValueUsd: number | null;
  fillRate: number | null;
  priceSlippagePct: number | null;
  isLive: boolean;
  executedAt: Date | null;
}

async function analyzeTradePerformance() {
  console.log("=".repeat(80));
  console.log("LIVE vs DRY RUN TRADE ANALYSIS");
  console.log("=".repeat(80));
  console.log();

  // Fetch all executed trades
  const allTrades = await db
    .select({
      id: executedTrades.id,
      orderId: executedTrades.orderId,
      side: executedTrades.side,
      status: executedTrades.status,
      requestedPrice: executedTrades.requestedPrice,
      executedPrice: executedTrades.executedPrice,
      requestedSize: executedTrades.requestedSize,
      executedSize: executedTrades.executedSize,
      slippage: executedTrades.slippage,
      executedAt: executedTrades.executedAt,
      createdAt: executedTrades.createdAt,
    })
    .from(executedTrades)
    .orderBy(executedTrades.createdAt);

  // Separate live vs dry run trades
  // Live trades have orderId that doesn't start with "dry-run-"
  const liveTrades: TradeAnalysis[] = [];
  const dryRunTrades: TradeAnalysis[] = [];

  for (const trade of allTrades) {
    const isLive = !trade.orderId?.startsWith("dry-run-");

    const reqPrice = new Decimal(trade.requestedPrice);
    const reqSize = new Decimal(trade.requestedSize);
    const requestedValueUsd = reqPrice.times(reqSize).toNumber();

    let executedValueUsd: number | null = null;
    let fillRate: number | null = null;
    let priceSlippagePct: number | null = null;

    if (trade.executedPrice && trade.executedSize) {
      const execPrice = new Decimal(trade.executedPrice);
      const execSize = new Decimal(trade.executedSize);
      executedValueUsd = execPrice.times(execSize).toNumber();
      fillRate = execSize.div(reqSize).times(100).toNumber();

      // Slippage: positive = paid more (bad for BUY), negative = received less (bad for SELL)
      if (!reqPrice.isZero()) {
        const slipPct = execPrice.minus(reqPrice).div(reqPrice).times(100);
        priceSlippagePct = slipPct.toNumber();
      }
    }

    const analysis: TradeAnalysis = {
      id: trade.id,
      side: trade.side,
      status: trade.status,
      requestedPrice: trade.requestedPrice,
      executedPrice: trade.executedPrice,
      requestedSize: trade.requestedSize,
      executedSize: trade.executedSize,
      slippage: trade.slippage,
      requestedValueUsd,
      executedValueUsd,
      fillRate,
      priceSlippagePct,
      isLive,
      executedAt: trade.executedAt,
    };

    if (isLive) {
      liveTrades.push(analysis);
    } else {
      dryRunTrades.push(analysis);
    }
  }

  // ============================================================================
  // LIVE TRADE ANALYSIS
  // ============================================================================
  console.log("📊 LIVE TRADES (" + liveTrades.length + " total)");
  console.log("-".repeat(80));

  if (liveTrades.length === 0) {
    console.log("No live trades found.");
  } else {
    // Group by side
    const liveBuys = liveTrades.filter((t) => t.side === "BUY");
    const liveSells = liveTrades.filter((t) => t.side === "SELL");

    console.log(`\n  BUY trades: ${liveBuys.length}`);
    for (const trade of liveBuys) {
      console.log(`    - $${trade.requestedValueUsd.toFixed(2)} requested`);
      console.log(`      Status: ${trade.status}`);
      console.log(`      Fill rate: ${trade.fillRate?.toFixed(1) ?? "N/A"}%`);
      console.log(
        `      Price slippage: ${trade.priceSlippagePct?.toFixed(3) ?? "N/A"}%`,
      );
      console.log(`      Date: ${trade.executedAt?.toISOString() ?? "N/A"}`);
    }

    console.log(`\n  SELL trades: ${liveSells.length}`);
    for (const trade of liveSells) {
      console.log(`    - $${trade.requestedValueUsd.toFixed(2)} requested`);
      console.log(`      Status: ${trade.status}`);
      console.log(`      Fill rate: ${trade.fillRate?.toFixed(1) ?? "N/A"}%`);
      console.log(
        `      Price slippage: ${trade.priceSlippagePct?.toFixed(3) ?? "N/A"}%`,
      );
      console.log(`      Date: ${trade.executedAt?.toISOString() ?? "N/A"}`);
    }

    // Calculate aggregates
    const liveWithSlippage = liveTrades.filter(
      (t) => t.priceSlippagePct !== null,
    );
    const liveWithFillRate = liveTrades.filter((t) => t.fillRate !== null);

    if (liveWithSlippage.length > 0) {
      const avgSlippage =
        liveWithSlippage.reduce(
          (sum, t) => sum + (t.priceSlippagePct ?? 0),
          0,
        ) / liveWithSlippage.length;
      const maxSlippage = Math.max(
        ...liveWithSlippage.map((t) => Math.abs(t.priceSlippagePct ?? 0)),
      );

      console.log(`\n  📈 LIVE SLIPPAGE STATISTICS:`);
      console.log(`     Average: ${avgSlippage.toFixed(3)}%`);
      console.log(`     Max absolute: ${maxSlippage.toFixed(3)}%`);
    }

    if (liveWithFillRate.length > 0) {
      const avgFillRate =
        liveWithFillRate.reduce((sum, t) => sum + (t.fillRate ?? 0), 0) /
        liveWithFillRate.length;
      const minFillRate = Math.min(
        ...liveWithFillRate.map((t) => t.fillRate ?? 100),
      );

      console.log(`\n  📈 LIVE FILL RATE STATISTICS:`);
      console.log(`     Average: ${avgFillRate.toFixed(1)}%`);
      console.log(`     Minimum: ${minFillRate.toFixed(1)}%`);
    }

    // By trade size bucket
    console.log(`\n  📊 SLIPPAGE BY TRADE SIZE:`);
    const sizeBuckets = [
      { name: "< $10", min: 0, max: 10, trades: [] as TradeAnalysis[] },
      { name: "$10 - $50", min: 10, max: 50, trades: [] as TradeAnalysis[] },
      { name: "$50 - $200", min: 50, max: 200, trades: [] as TradeAnalysis[] },
      {
        name: "$200 - $1000",
        min: 200,
        max: 1000,
        trades: [] as TradeAnalysis[],
      },
      {
        name: "> $1000",
        min: 1000,
        max: Infinity,
        trades: [] as TradeAnalysis[],
      },
    ];

    for (const trade of liveTrades) {
      for (const bucket of sizeBuckets) {
        if (
          trade.requestedValueUsd >= bucket.min &&
          trade.requestedValueUsd < bucket.max
        ) {
          bucket.trades.push(trade);
          break;
        }
      }
    }

    for (const bucket of sizeBuckets) {
      if (bucket.trades.length > 0) {
        const withSlip = bucket.trades.filter(
          (t) => t.priceSlippagePct !== null,
        );
        const avgSlip =
          withSlip.length > 0
            ? withSlip.reduce(
                (s, t) => s + Math.abs(t.priceSlippagePct ?? 0),
                0,
              ) / withSlip.length
            : 0;
        console.log(
          `     ${bucket.name}: ${bucket.trades.length} trades, avg slippage ${avgSlip.toFixed(3)}%`,
        );
      }
    }
  }

  // ============================================================================
  // DRY RUN COMPARISON
  // ============================================================================
  console.log("\n");
  console.log("📊 DRY RUN TRADES (" + dryRunTrades.length + " total)");
  console.log("-".repeat(80));

  if (dryRunTrades.length === 0) {
    console.log("No dry run trades found.");
  } else {
    const dryWithSlippage = dryRunTrades.filter(
      (t) => t.priceSlippagePct !== null,
    );
    const dryWithFillRate = dryRunTrades.filter((t) => t.fillRate !== null);

    if (dryWithSlippage.length > 0) {
      const avgSlippage =
        dryWithSlippage.reduce((sum, t) => sum + (t.priceSlippagePct ?? 0), 0) /
        dryWithSlippage.length;
      console.log(`  Average slippage: ${avgSlippage.toFixed(3)}%`);
    }

    if (dryWithFillRate.length > 0) {
      const avgFillRate =
        dryWithFillRate.reduce((sum, t) => sum + (t.fillRate ?? 0), 0) /
        dryWithFillRate.length;
      console.log(`  Average fill rate: ${avgFillRate.toFixed(1)}%`);
    }

    // Count by status
    const statusCounts = new Map<string, number>();
    for (const trade of dryRunTrades) {
      statusCounts.set(trade.status, (statusCounts.get(trade.status) ?? 0) + 1);
    }
    console.log(`  Status breakdown:`);
    for (const [status, count] of statusCounts) {
      console.log(`    ${status}: ${count}`);
    }
  }

  // ============================================================================
  // RECOMMENDATIONS
  // ============================================================================
  console.log("\n");
  console.log("💡 RECOMMENDATIONS FOR DRY RUN CALIBRATION");
  console.log("=".repeat(80));

  if (liveTrades.length >= 3) {
    const liveWithSlippage = liveTrades.filter(
      (t) => t.priceSlippagePct !== null,
    );
    const liveWithFillRate = liveTrades.filter((t) => t.fillRate !== null);

    if (liveWithSlippage.length > 0) {
      const avgSlippage =
        liveWithSlippage.reduce(
          (sum, t) => sum + Math.abs(t.priceSlippagePct ?? 0),
          0,
        ) / liveWithSlippage.length;
      const maxSlippage = Math.max(
        ...liveWithSlippage.map((t) => Math.abs(t.priceSlippagePct ?? 0)),
      );

      console.log(`\nBased on your ${liveTrades.length} live trades:`);
      console.log(`  • Average slippage: ${avgSlippage.toFixed(3)}%`);
      console.log(`  • Max slippage observed: ${maxSlippage.toFixed(3)}%`);
      console.log(
        `\n  Recommended DRY_RUN_SLIPPAGE_PCT = ${Math.ceil(avgSlippage * 10) / 10}`,
      );
    }

    if (liveWithFillRate.length > 0) {
      const avgFillRate =
        liveWithFillRate.reduce((sum, t) => sum + (t.fillRate ?? 0), 0) /
        liveWithFillRate.length;
      const minFillRate = Math.min(
        ...liveWithFillRate.map((t) => t.fillRate ?? 100),
      );

      console.log(`\n  • Average fill rate: ${avgFillRate.toFixed(1)}%`);
      console.log(`  • Minimum fill rate: ${minFillRate.toFixed(1)}%`);
      console.log(
        `\n  Recommended DRY_RUN_FILL_RATE_PCT = ${Math.floor(avgFillRate)}`,
      );
    }

    // Calculate P/L difference if we have matched trades
    const liveByDate = liveTrades
      .slice()
      .sort(
        (a, b) =>
          (a.executedAt?.getTime() ?? 0) - (b.executedAt?.getTime() ?? 0),
      );

    let totalLiveSlippageCost = 0;
    for (const trade of liveTrades) {
      if (trade.priceSlippagePct !== null && trade.requestedValueUsd) {
        // For BUY, positive slippage = loss; for SELL, negative slippage = loss
        const slippageCost =
          trade.requestedValueUsd * (trade.priceSlippagePct / 100);
        if (trade.side === "BUY") {
          totalLiveSlippageCost += slippageCost; // Paid more
        } else {
          totalLiveSlippageCost -= slippageCost; // Received less
        }
      }
    }

    console.log(
      `\n  💰 TOTAL SLIPPAGE COST FROM LIVE TRADES: $${totalLiveSlippageCost.toFixed(2)}`,
    );
  } else {
    console.log(
      `\n⚠️  Only ${liveTrades.length} live trade(s) found. Need at least 3 for reliable statistics.`,
    );
    console.log(`   Run more live trades to get better calibration data.`);
  }

  console.log("\n" + "=".repeat(80));

  // Return the analysis for programmatic use
  return {
    liveTrades,
    dryRunTrades,
    liveCount: liveTrades.length,
    dryRunCount: dryRunTrades.length,
  };
}

// Run the analysis
analyzeTradePerformance()
  .then((result) => {
    console.log(
      `\nAnalysis complete: ${result.liveCount} live, ${result.dryRunCount} dry-run trades`,
    );
    process.exit(0);
  })
  .catch((error) => {
    console.error("Error running analysis:", error);
    process.exit(1);
  });
