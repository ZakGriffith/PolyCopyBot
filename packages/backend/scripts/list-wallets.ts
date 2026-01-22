import { db } from "../src/db";
import { watchedAddresses } from "../src/db/schema";

async function listWallets() {
  const all = await db.select().from(watchedAddresses);
  console.log(`All watched addresses (${all.length}):\n`);

  for (const w of all) {
    const status = w.isActive
      ? w.executionEnabled
        ? "ACTIVE"
        : "PAUSED"
      : "INACTIVE";
    console.log(`[${status}] ${w.label || "(no label)"}`);
    console.log(`    Address: ${w.address}`);
    console.log(`    Proxy:   ${w.proxyWallet || "(none)"}`);
    console.log("");
  }

  process.exit(0);
}

listWallets();
