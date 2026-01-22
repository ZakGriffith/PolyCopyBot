// Find and remove duplicate watched addresses
import { db } from "../src/db";
import { watchedAddresses } from "../src/db/schema";
import { eq } from "drizzle-orm";

async function cleanupDuplicates() {
  const wallets = await db.select().from(watchedAddresses);

  console.log(`Found ${wallets.length} watched addresses:\n`);

  // Build a unified key for each wallet (the effective address being watched)
  // This is the proxy wallet if known, otherwise the address
  const getEffectiveAddress = (w: (typeof wallets)[0]): string => {
    // If proxy is known, use it
    if (w.proxyWallet) return w.proxyWallet.toLowerCase();
    // If address looks like a 0x address, use it
    if (w.address.toLowerCase().startsWith("0x"))
      return w.address.toLowerCase();
    // Otherwise it's a username - no effective address yet
    return `username:${w.address.toLowerCase()}`;
  };

  // Group by effective address
  const byEffective: Record<string, typeof wallets> = {};
  for (const w of wallets) {
    const key = getEffectiveAddress(w);
    if (!byEffective[key]) byEffective[key] = [];
    byEffective[key].push(w);
  }

  // Also check: does any wallet's address match another's proxy?
  for (const w of wallets) {
    const addrLower = w.address.toLowerCase();
    if (addrLower.startsWith("0x")) {
      // Check if this address appears as someone else's proxy
      for (const other of wallets) {
        if (
          other.id !== w.id &&
          other.proxyWallet?.toLowerCase() === addrLower
        ) {
          // These are the same - merge into one group
          const key = addrLower;
          if (!byEffective[key]) byEffective[key] = [];
          if (!byEffective[key].find((x) => x.id === w.id))
            byEffective[key].push(w);
          if (!byEffective[key].find((x) => x.id === other.id))
            byEffective[key].push(other);
        }
      }
    }
  }

  // Find duplicates
  const duplicateGroups: { key: string; wallets: typeof wallets }[] = [];
  const seenIds = new Set<string>();

  for (const [key, group] of Object.entries(byEffective)) {
    // Dedupe the group
    const unique = group.filter((w) => !seenIds.has(w.id));
    if (unique.length > 1) {
      duplicateGroups.push({ key, wallets: unique });
      unique.forEach((w) => seenIds.add(w.id));
    }
  }

  if (duplicateGroups.length === 0) {
    console.log("No duplicates found!");
    process.exit(0);
  }

  console.log(
    "═══════════════════════════════════════════════════════════════════",
  );
  console.log("DUPLICATE GROUPS FOUND");
  console.log(
    "═══════════════════════════════════════════════════════════════════\n",
  );

  const toDelete: string[] = [];

  for (const group of duplicateGroups) {
    console.log(`Duplicates for: ${group.key}`);
    // Keep the first one (oldest), mark others for deletion
    const sorted = group.wallets.sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );

    const [keep, ...remove] = sorted;
    console.log(`  ✓ KEEP: "${keep.label || keep.address}" (id: ${keep.id})`);

    for (const w of remove) {
      console.log(`  ✗ DELETE: "${w.label || w.address}" (id: ${w.id})`);
      toDelete.push(w.id);
    }
    console.log("");
  }

  if (toDelete.length === 0) {
    console.log("Nothing to delete.");
    process.exit(0);
  }

  console.log(`\nRemoving ${toDelete.length} duplicate entries...`);

  // Import observedTrades to handle foreign key
  const { observedTrades, skippedTrades, executedTrades } =
    await import("../src/db/schema");
  const { inArray } = await import("drizzle-orm");

  for (const id of toDelete) {
    try {
      // Get all observed trade IDs for this wallet
      const relatedObserved = await db
        .select({ id: observedTrades.id })
        .from(observedTrades)
        .where(eq(observedTrades.watchedAddressId, id));

      const observedIds = relatedObserved.map((o) => o.id);

      if (observedIds.length > 0) {
        // Import additional tables
        const { executionIntents, executedTrades: execTrades } =
          await import("../src/db/schema");

        // Delete execution intents that reference these observed trades
        for (const obsId of observedIds) {
          await db
            .delete(executionIntents)
            .where(eq(executionIntents.observedTradeId, obsId));
        }

        // Delete executed trades that reference these observed trades
        for (const obsId of observedIds) {
          await db
            .delete(execTrades)
            .where(eq(execTrades.observedTradeId, obsId));
        }

        // Delete skipped trades
        await db
          .delete(skippedTrades)
          .where(eq(skippedTrades.watchedAddressId, id));

        // Delete observed trades
        await db
          .delete(observedTrades)
          .where(eq(observedTrades.watchedAddressId, id));
      }

      // Now delete the watched address
      await db.delete(watchedAddresses).where(eq(watchedAddresses.id, id));
      console.log(`  ✓ Deleted: ${id}`);
    } catch (e: any) {
      console.log(`  ✗ Failed to delete ${id}: ${e.message}`);
    }
  }

  console.log("\n✅ Cleanup complete!");

  // Show remaining
  const remaining = await db.select().from(watchedAddresses);
  console.log(`\nRemaining watched addresses (${remaining.length}):`);
  for (const w of remaining) {
    const status = w.isActive
      ? w.executionEnabled
        ? "ACTIVE"
        : "PAUSED"
      : "INACTIVE";
    console.log(`  - ${w.label || w.address.slice(0, 10)} [${status}]`);
  }

  process.exit(0);
}

cleanupDuplicates();
