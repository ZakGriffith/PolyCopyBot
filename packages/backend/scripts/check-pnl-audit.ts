import "dotenv/config";
import { db } from "../src/db/index.js";
import { executedTrades, positions, systemState } from "../src/db/schema.js";
import { desc, eq, sql } from "drizzle-orm";

async function main() {
  console.log("=".repeat(80));
  console.log("P/L AUDIT - Checking all trades and positions");
  console.log("=".repeat(80));

  // Get initial balance setting
  const initialBalanceRow = await db
    .select()
    .from(systemState)
    .where(eq(systemState.key, "initial_wallet_balance"))
    .limit(1);
  
  const initialBalance = initialBalanceRow[0]?.value as number || 0;
  console.log(`\nInitial wallet balance setting: $${initialBalance}`);

  // Get all executed trades
  const trades = await db
    .select()
    .from(executedTrades)
    .orderBy(desc(executedTrades.executedAt));

  console.log(`\nTotal executed trades: ${trades.length}`);
  
  // Calculate totals
  let totalBuyCost = 0;
  let totalSellProceeds = 0;
  let totalRedeemProceeds = 0;
  let buyCount = 0;
  let sellCount = 0;
  let redeemCount = 0;

  for (const trade of trades) {
    const size = parseFloat(trade.executedSize || trade.requestedSize || "0");
    const price = parseFloat(trade.executedPrice || trade.requestedPrice || "0");
    const cost = size * price;

    if (trade.side === "BUY") {
      totalBuyCost += cost;
      buyCount++;
    } else if (trade.side === "SELL") {
      totalSellProceeds += cost;
      sellCount++;
    } else if (trade.side === "REDEEM") {
      // Redeem is at $1 per share for winning outcome
      totalRedeemProceeds += size * 1.0;
      redeemCount++;
    }
  }

  console.log(`\nTrade breakdown:`);
  console.log(`  BUY trades: ${buyCount} (total cost: $${totalBuyCost.toFixed(2)})`);
  console.log(`  SELL trades: ${sellCount} (total proceeds: $${totalSellProceeds.toFixed(2)})`);
  console.log(`  REDEEM trades: ${redeemCount} (total proceeds: $${totalRedeemProceeds.toFixed(2)})`);

  const netCashFlow = -totalBuyCost + totalSellProceeds + totalRedeemProceeds;
  console.log(`\nNet cash flow from trades: $${netCashFlow.toFixed(2)}`);
  console.log(`Expected wallet balance: $${(initialBalance + netCashFlow).toFixed(2)}`);

  // Get all positions
  const allPositions = await db.select().from(positions);
  
  let totalInvestedCost = 0;
  let totalUnrealizedPnl = 0;
  let totalRealizedPnl = 0;
  let openPositionCount = 0;
  let closedPositionCount = 0;

  console.log(`\n${"=".repeat(80)}`);
  console.log("POSITIONS:");
  console.log("=".repeat(80));

  for (const pos of allPositions) {
    const size = parseFloat(pos.size || "0");
    const totalCost = parseFloat(pos.totalCost || "0");
    const unrealizedPnl = parseFloat(pos.unrealizedPnl || "0");
    const realizedPnl = parseFloat(pos.realizedPnl || "0");

    if (pos.isOpen) {
      openPositionCount++;
      totalInvestedCost += totalCost;
      totalUnrealizedPnl += unrealizedPnl;
      console.log(`  [OPEN] ${pos.marketQuestion?.slice(0, 50)}...`);
      console.log(`         Size: ${size.toFixed(2)} | Cost: $${totalCost.toFixed(2)} | U P/L: $${unrealizedPnl.toFixed(2)}`);
    } else {
      closedPositionCount++;
    }
    totalRealizedPnl += realizedPnl;
  }

  console.log(`\nPosition summary:`);
  console.log(`  Open positions: ${openPositionCount}`);
  console.log(`  Closed positions: ${closedPositionCount}`);
  console.log(`  Total invested (cost basis): $${totalInvestedCost.toFixed(2)}`);
  console.log(`  Total unrealized P/L: $${totalUnrealizedPnl.toFixed(2)}`);
  console.log(`  Total realized P/L: $${totalRealizedPnl.toFixed(2)}`);
  console.log(`  Combined P/L: $${(totalUnrealizedPnl + totalRealizedPnl).toFixed(2)}`);

  // Get current account balance
  const accountBalanceRow = await db
    .select()
    .from(systemState)
    .where(eq(systemState.key, "account_balance"))
    .limit(1);
  
  const currentBalance = accountBalanceRow[0]?.value as number || 0;
  console.log(`\nCurrent wallet balance (from system): $${currentBalance.toFixed(2)}`);

  // Calculate what portfolio value SHOULD be
  const calculatedPortfolio = currentBalance + totalInvestedCost;
  console.log(`Calculated portfolio: $${calculatedPortfolio.toFixed(2)}`);

  // What it should be based on starting balance and P/L
  const expectedFromPnl = initialBalance + totalRealizedPnl + totalUnrealizedPnl;
  console.log(`Expected portfolio (start + P/L): $${expectedFromPnl.toFixed(2)}`);

  console.log(`\n${"=".repeat(80)}`);
  console.log("DISCREPANCY ANALYSIS:");
  console.log("=".repeat(80));
  
  if (initialBalance > 0) {
    const actualChange = calculatedPortfolio - initialBalance;
    const reportedPnl = totalRealizedPnl + totalUnrealizedPnl;
    const discrepancy = actualChange - reportedPnl;
    
    console.log(`  Started with: $${initialBalance.toFixed(2)}`);
    console.log(`  Current portfolio: $${calculatedPortfolio.toFixed(2)}`);
    console.log(`  Actual change: $${actualChange.toFixed(2)}`);
    console.log(`  Reported P/L: $${reportedPnl.toFixed(2)}`);
    console.log(`  DISCREPANCY: $${discrepancy.toFixed(2)}`);
    
    if (Math.abs(discrepancy) > 1) {
      console.log(`\n  ⚠️  WARNING: Significant discrepancy detected!`);
      console.log(`  Possible causes:`);
      console.log(`  - Trades executed but position not updated`);
      console.log(`  - Failed trades that still deducted funds`);
      console.log(`  - Position tracking out of sync with actual holdings`);
    }
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
