import "dotenv/config";
import { db } from "../src/db/index.js";
import { positions } from "../src/db/schema.js";
import { sql } from "drizzle-orm";

async function main() {
  console.log("Verifying positions data...\n");

  // Get all positions with details
  const allPositions = await db.select().from(positions);

  console.log(`Total positions: ${allPositions.length}\n`);

  let totalOpenCost = 0;
  let totalOpenValue = 0;
  let totalRealizedPnl = 0;
  let totalUnrealizedPnl = 0;

  for (const pos of allPositions) {
    const size = parseFloat(pos.size || "0");
    const cost = parseFloat(pos.totalCost || "0");
    const lastPrice = parseFloat(pos.lastPrice || "0");
    const unrealizedPnl = parseFloat(pos.unrealizedPnl || "0");
    const realizedPnl = parseFloat(pos.realizedPnl || "0");
    const marketValue = size * lastPrice;

    if (pos.isOpen) {
      totalOpenCost += cost;
      totalOpenValue += marketValue;
      totalUnrealizedPnl += unrealizedPnl;
      console.log(`[OPEN] ${pos.marketQuestion?.slice(0, 60)}...`);
      console.log(`  Size: ${size.toFixed(4)} | Cost: $${cost.toFixed(4)} | Last Price: $${lastPrice.toFixed(4)}`);
      console.log(`  Market Value: $${marketValue.toFixed(4)} | Unrealized P/L: $${unrealizedPnl.toFixed(4)}`);
      console.log(`  Entry Price: $${pos.averageEntryPrice}`);
    }
    totalRealizedPnl += realizedPnl;
  }

  console.log(`\n${"=".repeat(60)}`);
  console.log(`SUMMARY:`);
  console.log(`  Open positions cost (what we spent): $${totalOpenCost.toFixed(4)}`);
  console.log(`  Open positions market value: $${totalOpenValue.toFixed(4)}`);
  console.log(`  Total unrealized P/L: $${totalUnrealizedPnl.toFixed(4)}`);
  console.log(`  Total realized P/L: $${totalRealizedPnl.toFixed(4)}`);
  console.log(`  Combined P/L: $${(totalRealizedPnl + totalUnrealizedPnl).toFixed(4)}`);

  // Also run the SQL that the API uses
  const positionPnl = await db
    .select({
      realizedPnl: sql<string>`coalesce(sum(realized_pnl::numeric), 0)`,
      unrealizedPnl: sql<string>`coalesce(sum(unrealized_pnl::numeric) filter (where is_open = true), 0)`,
      openCount: sql<number>`count(*) filter (where is_open = true)`,
      openCost: sql<string>`coalesce(sum(total_cost::numeric) filter (where is_open = true), 0)`,
    })
    .from(positions);

  console.log(`\nAPI query results:`);
  console.log(`  openCost: $${positionPnl[0]?.openCost}`);
  console.log(`  realizedPnl: $${positionPnl[0]?.realizedPnl}`);
  console.log(`  unrealizedPnl: $${positionPnl[0]?.unrealizedPnl}`);
  console.log(`  openCount: ${positionPnl[0]?.openCount}`);

  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
