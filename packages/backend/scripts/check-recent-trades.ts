import { db } from "../src/db/index.js";
import { observedTrades, watchedAddresses } from "../src/db/schema.js";
import { desc, eq } from "drizzle-orm";

async function check() {
  console.log("=== Last 10 Observed Trades with Wallet Details ===\n");

  const recent = await db
    .select({
      trade: observedTrades,
      wallet: {
        address: watchedAddresses.address,
        proxyWallet: watchedAddresses.proxyWallet,
        label: watchedAddresses.label,
      },
    })
    .from(observedTrades)
    .leftJoin(
      watchedAddresses,
      eq(observedTrades.watchedAddressId, watchedAddresses.id),
    )
    .orderBy(desc(observedTrades.createdAt))
    .limit(10);

  for (const { trade, wallet } of recent) {
    console.log("─".repeat(60));
    console.log(
      "Wallet:",
      wallet?.label || "unknown",
      `(${wallet?.address || "?"})`,
    );
    console.log("Proxy:", wallet?.proxyWallet || "none");
    console.log("Trade ID:", trade.sourceTradeId);
    console.log("Time (DB created):", trade.createdAt.toISOString());
    console.log(
      "Time (executed):",
      trade.executedAt?.toISOString() || "unknown",
    );
    console.log("Market:", trade.marketSlug || trade.marketId);
    console.log(
      "Side:",
      trade.side,
      "| Price:",
      trade.price,
      "| Size:",
      trade.size,
    );
    console.log("");
  }

  process.exit(0);
}

check();
