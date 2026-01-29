import "dotenv/config";
import { db } from "../src/db/index.js";
import { systemState } from "../src/db/schema.js";
import { eq } from "drizzle-orm";

async function main() {
  const newBalance = parseFloat(process.argv[2] || "150");
  
  console.log(`Resetting simulated wallet balance to $${newBalance}...\n`);

  await db
    .update(systemState)
    .set({
      value: newBalance,
      updatedAt: new Date(),
      updatedBy: "reset-script",
    })
    .where(eq(systemState.key, "simulated_wallet_balance"));

  console.log(`Done! Simulated wallet balance is now $${newBalance}`);
  console.log("\nThis only affects DRY RUN mode. In live mode, your actual on-chain balance is used.");
  
  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
