import "dotenv/config";
import { db } from "../src/db/index.js";
import { skippedTrades, systemState } from "../src/db/schema.js";
import { desc, eq } from "drizzle-orm";
import { getSystemService } from "../src/services/system.js";

async function main() {
  console.log("=== BALANCE DEBUG ===\n");

  // 1. Check system state for dry_run_mode
  const dryRunSetting = await db
    .select()
    .from(systemState)
    .where(eq(systemState.key, "dry_run_mode"))
    .limit(1);
  console.log("Dry Run Mode:", dryRunSetting[0]?.value);

  // 2. Get current settings including accountBalance
  const system = getSystemService();
  const settings = await system.getSettings();
  console.log("\nCurrent Settings:");
  console.log("  - dryRunMode:", settings.dryRunMode);
  console.log("  - accountBalance:", settings.accountBalance);

  // 3. Get on-chain balance directly
  const onChainBalance = await system.getOnChainUsdcBalance();
  console.log("  - onChainBalance (direct):", onChainBalance);

  // 4. Get simulated wallet balance (for dry run)
  const simulatedBalance = await system.getSimulatedWalletBalance();
  console.log("  - simulatedBalance:", simulatedBalance);

  // 5. Check recent INSUFFICIENT_BALANCE skips
  console.log("\n=== Recent INSUFFICIENT_BALANCE Skips ===\n");
  const recentSkips = await db
    .select()
    .from(skippedTrades)
    .where(eq(skippedTrades.reason, "INSUFFICIENT_BALANCE"))
    .orderBy(desc(skippedTrades.createdAt))
    .limit(5);

  if (recentSkips.length === 0) {
    console.log("No recent INSUFFICIENT_BALANCE skips found.");
  } else {
    for (const skip of recentSkips) {
      console.log(`Skip at ${skip.createdAt}:`);
      console.log(`  - Market: ${skip.marketQuestion?.substring(0, 50)}...`);
      console.log(`  - Side: ${skip.side}, Size: ${skip.size}`);
      console.log(`  - Details:`, JSON.stringify(skip.details, null, 2));
      console.log("");
    }
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
