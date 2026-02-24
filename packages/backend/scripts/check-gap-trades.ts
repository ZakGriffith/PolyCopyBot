/**
 * One-off: list observed trades for the single watched wallet in a time window
 * to see if the whale traded during a "gap" (e.g. 2:49 PM - 3:41 PM).
 * Usage: yarn exec tsx scripts/check-gap-trades.ts
 */
import { db } from "../src/db/index.js";
import { observedTrades, watchedAddresses } from "../src/db/schema.js";
import { desc, eq, and, gte, lte } from "drizzle-orm";

const WALLET_ADDRESS = "0xf247584e41117bbbe4cc06e4d2c95741792a5216"; // 1H Crypto

async function main() {
  const wallet = await db
    .select({ id: watchedAddresses.id, label: watchedAddresses.label })
    .from(watchedAddresses)
    .where(eq(watchedAddresses.address, WALLET_ADDRESS))
    .limit(1);

  if (!wallet.length) {
    console.log("Watched address not found:", WALLET_ADDRESS);
    process.exit(1);
  }

  const watchedId = wallet[0].id;
  const label = wallet[0].label || "?";

  // Last 24 hours so we definitely include 2:49 PM and 3:41 PM
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const trades = await db
    .select({
      executedAt: observedTrades.executedAt,
      marketSlug: observedTrades.marketSlug,
      side: observedTrades.side,
      price: observedTrades.price,
      size: observedTrades.size,
      sourceTradeId: observedTrades.sourceTradeId,
    })
    .from(observedTrades)
    .where(
      and(
        eq(observedTrades.watchedAddressId, watchedId),
        gte(observedTrades.executedAt, since),
      ),
    )
    .orderBy(desc(observedTrades.executedAt));

  console.log(`\nObserved trades for "${label}" (last 24h) – most recent first:\n`);
  console.log("Count:", trades.length);
  console.log("");

  for (const t of trades) {
    const ex = t.executedAt as Date;
    const timeStr = ex.toLocaleString("en-US", {
      hour12: true,
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    console.log(`${timeStr}  ${t.side}  ${t.price} x ${t.size}  ${(t.marketSlug || "").slice(0, 50)}`);
  }

  console.log("\nIf there are no trades between 2:49 PM and 3:41 PM, the whale did not trade in that gap.");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
