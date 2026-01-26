import "dotenv/config";
import { db } from "../src/db/index.js";
import { systemState } from "../src/db/schema.js";
import { sql } from "drizzle-orm";

async function main() {
  console.log("All system settings:\n");

  const settings = await db.select().from(systemState);

  // Sort and display relevant ones
  const relevant = [
    "account_balance",
    "initial_wallet_balance", 
    "simulated_wallet_balance",
    "dry_run_mode",
  ];

  for (const key of relevant) {
    const setting = settings.find(s => s.key === key);
    console.log(`${key}: ${JSON.stringify(setting?.value)}`);
  }

  console.log("\n--- All settings ---");
  for (const s of settings.sort((a, b) => a.key.localeCompare(b.key))) {
    if (typeof s.value === 'object') {
      console.log(`${s.key}: ${JSON.stringify(s.value)}`);
    } else {
      console.log(`${s.key}: ${s.value}`);
    }
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
