/**
 * Compare our observed_trades with Polymarket Data API for the "gap" window
 * (e.g. 02:49 PM - 03:41 PM) to see if we're missing any trades.
 * Usage: yarn exec tsx scripts/compare-gap-with-polymarket.ts
 */
import { db } from "../src/db/index.js";
import { observedTrades, watchedAddresses } from "../src/db/schema.js";
import { desc, eq, and, gte, lte } from "drizzle-orm";

const WALLET_ADDRESS = "0xf247584e41117bbbe4cc06e4d2c95741792a5216"; // 1H Crypto

// Gap boundaries (from your report): last trade before gap at 02:49:01, first after at 03:41:43.
// We'll derive exact timestamps from DB so we're timezone-consistent.
const GAP_END_LOCAL = "15:41:43"; // 03:41:43 PM
const GAP_START_LOCAL = "14:49:01"; // 02:49:01 PM - last trade before gap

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

  // Get observed trades in a window that includes the gap (e.g. same day)
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const allInWindow = await db
    .select({
      executedAt: observedTrades.executedAt,
      sourceTradeId: observedTrades.sourceTradeId,
      marketSlug: observedTrades.marketSlug,
      side: observedTrades.side,
      price: observedTrades.price,
      size: observedTrades.size,
    })
    .from(observedTrades)
    .where(
      and(
        eq(observedTrades.watchedAddressId, watchedId),
        gte(observedTrades.executedAt, since),
      ),
    )
    .orderBy(desc(observedTrades.executedAt));

  // Find gap boundaries: last trade at ~02:49 and first at ~03:41 (when sorted desc, 03:41 is first, then ... gap ... then 02:49)
  const asDates = allInWindow.map((t) => ({
    ...t,
    executedAt: t.executedAt as Date,
  }));
  let gapStartUnix: number | null = null;
  let gapEndUnix: number | null = null;
  for (let i = 0; i < asDates.length - 1; i++) {
    const curr = asDates[i].executedAt.getTime();
    const next = asDates[i + 1].executedAt.getTime();
    const diffMin = (curr - next) / (60 * 1000);
    if (diffMin > 30) {
      // Gap > 30 min: gap is (next+1s, curr-1s) in Unix
      gapEndUnix = Math.floor(curr / 1000) - 1;
      gapStartUnix = Math.floor(next / 1000) + 1;
      console.log(
        `Detected gap: ${asDates[i + 1].executedAt.toISOString()} -> ${asDates[i].executedAt.toISOString()} (${diffMin.toFixed(0)} min)\n`,
      );
      break;
    }
  }

  if (gapStartUnix == null || gapEndUnix == null) {
    console.log("Could not detect a >30min gap in last 24h. Using fixed window.");
    // Use Feb 10, 2026 19:49:01 UTC to 20:41:43 UTC (if your 2:49/3:41 are Eastern)
    const feb10 = new Date("2026-02-10T00:00:00Z").getTime() / 1000;
    gapStartUnix = feb10 + 19 * 3600 + 49 * 60 + 1;
    gapEndUnix = feb10 + 20 * 3600 + 41 * 60 + 43;
  }

  console.log(`Gap window (Unix): ${gapStartUnix} - ${gapEndUnix}`);
  console.log(
    `         (UTC): ${new Date(gapStartUnix * 1000).toISOString()} - ${new Date(gapEndUnix * 1000).toISOString()}\n`,
  );

  // Our observed trades strictly inside the gap
  const gapStartDate = new Date(gapStartUnix * 1000);
  const gapEndDate = new Date(gapEndUnix * 1000);
  const oursInGap = await db
    .select({
      executedAt: observedTrades.executedAt,
      sourceTradeId: observedTrades.sourceTradeId,
      marketSlug: observedTrades.marketSlug,
      side: observedTrades.side,
    })
    .from(observedTrades)
    .where(
      and(
        eq(observedTrades.watchedAddressId, watchedId),
        gte(observedTrades.executedAt, gapStartDate),
        lte(observedTrades.executedAt, gapEndDate),
      ),
    )
    .orderBy(desc(observedTrades.executedAt));

  console.log("--- Our DB: observed trades inside gap ---");
  console.log("Count:", oursInGap.length);
  oursInGap.forEach((t) => {
    const ex = t.executedAt as Date;
    console.log(`  ${ex.toISOString()}  ${t.side}  ${t.marketSlug || t.sourceTradeId}`);
  });
  console.log("");

  // Polymarket Data API: activity with start/end
  const url = `https://data-api.polymarket.com/activity?user=${WALLET_ADDRESS}&type=TRADE&limit=500&start=${gapStartUnix}&end=${gapEndUnix}&sortBy=TIMESTAMP&sortDirection=ASC`;
  console.log("--- Polymarket Data API: activity in same window ---");
  console.log("GET", url.replace(WALLET_ADDRESS, "0x..."), "\n");

  const res = await fetch(url, { method: "GET", headers: { Accept: "application/json" } });
  if (!res.ok) {
    console.error("Polymarket API error:", res.status, await res.text());
    process.exit(1);
  }

  const data = (await res.json()) as any;
  const items = Array.isArray(data) ? data : data?.value ?? data?.data ?? [];
  const trades = items.filter((x: any) => x.type === "TRADE");

  console.log("Count:", trades.length);
  trades.forEach((t: any) => {
    const ts = t.timestamp != null ? new Date(t.timestamp * 1000).toISOString() : "?";
    console.log(`  ${ts}  ${t.side}  ${t.slug || t.title || t.conditionId}`);
  });
  console.log("");

  // Compare
  const ourIds = new Set(oursInGap.map((t) => (t.sourceTradeId as string) || ""));
  const polyIds = new Set(
    trades.map((t: any) => t.transactionHash || `${t.timestamp}-${t.asset}`),
  );

  const onlyOnPolymarket = trades.filter((t: any) => {
    const id = t.transactionHash || `${t.timestamp}-${t.asset}`;
    return !ourIds.has(id);
  });
  const onlyInOurs = oursInGap.filter((t) => !polyIds.has(t.sourceTradeId as string));

  console.log("--- Comparison ---");
  if (trades.length > 0 && oursInGap.length === 0) {
    console.log("MISSING DATA: Polymarket shows", trades.length, "trades in the gap; we have 0.");
    console.log("We are missing these trades (first 20):");
    onlyOnPolymarket.slice(0, 20).forEach((t: any) => {
      const ts = t.timestamp != null ? new Date(t.timestamp * 1000).toISOString() : "?";
      console.log(`  ${ts}  ${t.side}  ${t.slug || t.title}  price=${t.price} size=${t.size}`);
    });
  } else if (trades.length === 0 && oursInGap.length === 0) {
    console.log("No trades in gap on either side. Whale did not trade in this window.");
  } else {
    console.log("Ours in gap:", oursInGap.length, "| Polymarket in gap:", trades.length);
    if (onlyOnPolymarket.length > 0) {
      console.log("Only on Polymarket (we're missing):", onlyOnPolymarket.length);
    }
    if (onlyInOurs.length > 0) {
      console.log("Only in ours:", onlyInOurs.length);
    }
  }

  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
