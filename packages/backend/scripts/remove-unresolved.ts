// Remove unresolved username entries (no proxy discovered)
import { db } from "../src/db";
import {
  watchedAddresses,
  observedTrades,
  skippedTrades,
  executionIntents,
  executedTrades,
} from "../src/db/schema";
import { eq, and, isNull } from "drizzle-orm";

async function removeUnresolved() {
  // Find entries that look like usernames (don't start with 0x) and have no proxy
  const all = await db.select().from(watchedAddresses);

  const unresolved = all.filter(
    (w) => !w.address.toLowerCase().startsWith("0x") && !w.proxyWallet,
  );

  console.log(`Found ${unresolved.length} unresolved username entries:\n`);

  for (const w of unresolved) {
    console.log(`- "${w.label || w.address}" (address: ${w.address})`);
  }

  if (unresolved.length === 0) {
    console.log("Nothing to remove.");
    process.exit(0);
  }

  console.log(`\nRemoving ${unresolved.length} entries...`);

  for (const w of unresolved) {
    try {
      // Get related observed trades
      const related = await db
        .select({ id: observedTrades.id })
        .from(observedTrades)
        .where(eq(observedTrades.watchedAddressId, w.id));

      // Delete cascade
      for (const obs of related) {
        await db
          .delete(executionIntents)
          .where(eq(executionIntents.observedTradeId, obs.id));
        await db
          .delete(executedTrades)
          .where(eq(executedTrades.observedTradeId, obs.id));
      }
      await db
        .delete(skippedTrades)
        .where(eq(skippedTrades.watchedAddressId, w.id));
      await db
        .delete(observedTrades)
        .where(eq(observedTrades.watchedAddressId, w.id));
      await db.delete(watchedAddresses).where(eq(watchedAddresses.id, w.id));

      console.log(`  ✓ Removed: ${w.label || w.address}`);
    } catch (e: any) {
      console.log(`  ✗ Failed: ${w.label || w.address} - ${e.message}`);
    }
  }

  // Show remaining
  const remaining = await db.select().from(watchedAddresses);
  console.log(`\n✅ Done! Remaining watched addresses (${remaining.length}):`);
  for (const w of remaining) {
    const status = w.isActive
      ? w.executionEnabled
        ? "ACTIVE"
        : "PAUSED"
      : "INACTIVE";
    console.log(`  [${status}] ${w.label || w.address.slice(0, 12)}`);
  }

  process.exit(0);
}

removeUnresolved();
