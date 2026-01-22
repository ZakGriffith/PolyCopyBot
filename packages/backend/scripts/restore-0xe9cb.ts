import { db } from "../src/db";
import { watchedAddresses } from "../src/db/schema";
import { eq } from "drizzle-orm";

async function restore() {
  const result = await db
    .update(watchedAddresses)
    .set({
      removedAt: null,
      isActive: true,
      executionEnabled: true,
    })
    .where(
      eq(
        watchedAddresses.address,
        "0xe9cbb1c9b3f7f411dd4fdf2ea7afa780c8b4d096",
      ),
    )
    .returning();

  console.log("Updated:", result.length, "row(s)");
  if (result.length > 0) {
    console.log("  isActive:", result[0].isActive);
    console.log("  executionEnabled:", result[0].executionEnabled);
    console.log("  removedAt:", result[0].removedAt);
  }

  // Show final list
  const all = await db.select().from(watchedAddresses);
  console.log("\nAll watched addresses:");
  for (const w of all) {
    const status = w.removedAt
      ? "REMOVED"
      : w.isActive
        ? w.executionEnabled
          ? "ACTIVE"
          : "PAUSED"
        : "INACTIVE";
    console.log(`  [${status}] ${w.label || w.address.slice(0, 15)}`);
  }

  process.exit(0);
}

restore();
