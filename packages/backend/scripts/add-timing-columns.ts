import { db } from "../src/db";
import { sql } from "drizzle-orm";

async function addColumns() {
  try {
    console.log("Adding bot_recorded_at column...");
    await db.execute(
      sql`ALTER TABLE trade_archive ADD COLUMN IF NOT EXISTS bot_recorded_at timestamp`,
    );
    console.log("✓ Added bot_recorded_at");

    console.log("Adding bot_decision_at column...");
    await db.execute(
      sql`ALTER TABLE trade_archive ADD COLUMN IF NOT EXISTS bot_decision_at timestamp`,
    );
    console.log("✓ Added bot_decision_at");

    console.log("\nDone! Columns added successfully.");
  } catch (e: any) {
    console.error("Error:", e.message);
  }
  process.exit(0);
}

addColumns();
