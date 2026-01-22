import { db } from "../src/db";
import { watchedAddresses } from "../src/db/schema";
import { eq } from "drizzle-orm";

async function restoreWallets() {
  // Restore gigabool as "gabagool" and tcp as "tcp2"

  // Find gigabool (0xf444...)
  const gigabool = await db
    .select()
    .from(watchedAddresses)
    .where(
      eq(
        watchedAddresses.address,
        "0xf444220e8d32f456c39b6b727e7bb5bc41d8c970",
      ),
    );

  if (gigabool.length > 0) {
    await db
      .update(watchedAddresses)
      .set({
        removedAt: null,
        isActive: true,
        executionEnabled: true,
        label: "gabagool",
      })
      .where(eq(watchedAddresses.id, gigabool[0].id));
    console.log("✓ Restored gabagool (was gigabool)");
  } else {
    console.log("✗ Could not find gigabool entry");
  }

  // Find tcp (0x6b7c...)
  const tcp = await db
    .select()
    .from(watchedAddresses)
    .where(
      eq(
        watchedAddresses.address,
        "0x6b7c75862e64d6e976d2c08ad9f9b54add6c5f83",
      ),
    );

  if (tcp.length > 0) {
    await db
      .update(watchedAddresses)
      .set({
        removedAt: null,
        isActive: true,
        executionEnabled: true,
        label: "tcp2",
      })
      .where(eq(watchedAddresses.id, tcp[0].id));
    console.log("✓ Restored tcp2 (was tcp)");
  } else {
    console.log("✗ Could not find tcp entry");
  }

  // Show updated list
  const all = await db.select().from(watchedAddresses);
  console.log(`\nUpdated watched addresses (${all.length}):`);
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

restoreWallets();
