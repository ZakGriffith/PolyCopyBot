import { db } from "../src/db/index.js";
import { skippedTrades } from "../src/db/schema.js";
import { desc, sql } from "drizzle-orm";

async function main() {
  // Count by reason
  const reasonCounts = await db
    .select({
      reason: skippedTrades.reason,
      count: sql<number>`count(*)`,
    })
    .from(skippedTrades)
    .groupBy(skippedTrades.reason)
    .orderBy(desc(sql`count(*)`));

  console.log("Skipped trades by reason:");
  console.log("=".repeat(60));
  for (const r of reasonCounts) {
    console.log(`  ${r.reason}: ${r.count}`);
  }

  // Get some details
  const recent = await db
    .select({
      reason: skippedTrades.reason,
      details: skippedTrades.details,
      sourcePrice: skippedTrades.sourcePrice,
      currentPrice: skippedTrades.currentPrice,
      priceDeviation: skippedTrades.priceDeviation,
    })
    .from(skippedTrades)
    .orderBy(desc(skippedTrades.createdAt))
    .limit(10);

  console.log("\nRecent skipped trades:");
  console.log("-".repeat(60));
  for (const s of recent) {
    console.log(`Reason: ${s.reason}`);
    console.log(`  Source price: ${s.sourcePrice}, Current: ${s.currentPrice}`);
    console.log(`  Deviation: ${s.priceDeviation}%`);
    if (s.details)
      console.log(`  Details: ${JSON.stringify(s.details).substring(0, 100)}`);
    console.log();
  }

  process.exit(0);
}

main().catch(console.error);
