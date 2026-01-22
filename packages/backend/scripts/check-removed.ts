import { db } from "../src/db";
import { watchedAddresses } from "../src/db/schema";
import { isNotNull, eq } from "drizzle-orm";

async function checkRemoved() {
  // Check for soft-deleted entries (removedAt set)
  const removed = await db
    .select()
    .from(watchedAddresses)
    .where(isNotNull(watchedAddresses.removedAt));

  console.log(`Entries with removedAt set: ${removed.length}`);
  for (const w of removed) {
    console.log(`  - ${w.label || w.address} | removedAt: ${w.removedAt}`);
  }

  // Also show all entries regardless
  const all = await db.select().from(watchedAddresses);
  console.log(`\nAll entries in table: ${all.length}`);
  for (const w of all) {
    const status = w.removedAt
      ? "REMOVED"
      : w.isActive
        ? w.executionEnabled
          ? "ACTIVE"
          : "PAUSED"
        : "INACTIVE";
    console.log(`  [${status}] ${w.label || w.address.slice(0, 20)}`);
    console.log(`      addr: ${w.address}`);
    console.log(`      proxy: ${w.proxyWallet || "(none)"}`);
  }

  process.exit(0);
}

checkRemoved();
