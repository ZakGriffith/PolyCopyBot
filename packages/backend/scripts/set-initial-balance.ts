import "dotenv/config";
import { db } from "../src/db/index.js";
import { systemState } from "../src/db/schema.js";
import { eq } from "drizzle-orm";

async function main() {
  const initialBalance = 154; // User started with $154

  // Check if setting exists
  const existing = await db
    .select()
    .from(systemState)
    .where(eq(systemState.key, "initial_wallet_balance"))
    .limit(1);

  if (existing[0]) {
    await db
      .update(systemState)
      .set({ value: initialBalance })
      .where(eq(systemState.key, "initial_wallet_balance"));
    console.log(`Updated initial_wallet_balance to $${initialBalance}`);
  } else {
    await db.insert(systemState).values({
      key: "initial_wallet_balance",
      value: initialBalance,
    });
    console.log(`Created initial_wallet_balance = $${initialBalance}`);
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
