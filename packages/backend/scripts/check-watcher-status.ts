import { db } from "../src/db/index.js";
import { watchedAddresses, observedTrades } from "../src/db/schema.js";
import { desc } from "drizzle-orm";
import { getPolymarketClient } from "../src/services/polymarket-client.js";

async function check() {
  console.log("=== Watched Addresses ===");
  const addresses = await db.select().from(watchedAddresses);

  if (addresses.length === 0) {
    console.log("No watched addresses configured!");
  } else {
    for (const addr of addresses) {
      console.log(
        "-",
        addr.label || addr.address.slice(0, 10) + "...",
        "| Active:",
        addr.isActive,
        "| Exec enabled:",
        addr.executionEnabled,
        "| Last observed:",
        addr.lastObservedAt?.toISOString() || "never",
      );
    }
  }

  console.log("\n=== Recent Observed Trades (last 5) ===");
  const recent = await db
    .select()
    .from(observedTrades)
    .orderBy(desc(observedTrades.createdAt))
    .limit(5);

  if (recent.length === 0) {
    console.log("No observed trades in database");
  } else {
    for (const t of recent) {
      console.log(
        "-",
        t.createdAt.toISOString(),
        "|",
        t.side,
        "|",
        (t.marketSlug || t.marketId).slice(0, 50),
      );
    }
  }

  // Check if the watched wallet has recent activity on Polymarket
  if (addresses.length > 0) {
    const addr = addresses[0];
    const targetAddr = addr.proxyWallet || addr.address;
    console.log(
      `\n=== Checking Polymarket API for ${targetAddr.slice(0, 10)}... ===`,
    );

    try {
      const polymarket = getPolymarketClient();
      const trades = await polymarket.getTradesForAddress(targetAddr, 10);

      if (trades.length === 0) {
        console.log(
          "No trades found on Polymarket for this address in recent history",
        );
      } else {
        console.log(`Found ${trades.length} recent trades on Polymarket:`);
        for (const t of trades.slice(0, 5)) {
          const timestamp = t.timestamp || t.createdAt || "unknown";
          console.log(
            "-",
            timestamp,
            "|",
            t.side,
            "|",
            t.market?.slug?.slice(0, 40) ||
              t.marketId?.slice(0, 20) ||
              "unknown market",
          );
        }
      }
    } catch (error) {
      console.log(
        "Error fetching from Polymarket:",
        error instanceof Error ? error.message : error,
      );
    }
  }

  process.exit(0);
}

check();
