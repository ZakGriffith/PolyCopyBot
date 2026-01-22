// Analyze trading patterns across watched wallets
import { db } from "../src/db";
import { watchedAddresses } from "../src/db/schema";

const DATA_API = "https://data-api.polymarket.com";

interface TradeInfo {
  wallet: string;
  timestamp: Date;
  type: string;
  market: string;
  size: number;
}

async function analyzePatterns() {
  const wallets = await db.select().from(watchedAddresses);
  console.log(`Analyzing ${wallets.length} wallets for trading patterns...\n`);

  const allTrades: TradeInfo[] = [];
  const walletLastTrades: Record<string, Date> = {};

  for (const wallet of wallets) {
    const walletName = wallet.label || wallet.address.slice(0, 10);
    const proxyAddress = wallet.proxyWallet || wallet.address;

    try {
      const url = `${DATA_API}/activity?user=${proxyAddress}&limit=50`;
      const res = await fetch(url, { headers: { Accept: "application/json" } });

      if (!res.ok) continue;

      const data = await res.json();
      const trades = (Array.isArray(data) ? data : data.value || []).filter(
        (t: any) => t.type === "TRADE",
      );

      for (const t of trades) {
        const ts =
          typeof t.timestamp === "number" && t.timestamp < 946684800000
            ? new Date(t.timestamp * 1000)
            : new Date(t.timestamp);

        allTrades.push({
          wallet: walletName,
          timestamp: ts,
          type: `${t.type} ${t.side}`,
          market: t.slug || t.title || "unknown",
          size: t.usdcSize || t.size || 0,
        });
      }

      if (trades.length > 0) {
        const lastTs = trades[0].timestamp;
        walletLastTrades[walletName] =
          typeof lastTs === "number" && lastTs < 946684800000
            ? new Date(lastTs * 1000)
            : new Date(lastTs);
      }
    } catch (e) {
      // skip
    }
  }

  // Sort all trades by time
  allTrades.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());

  // Group wallets by their last trade time (within 5 minute windows)
  console.log(
    "═══════════════════════════════════════════════════════════════════",
  );
  console.log("WALLETS GROUPED BY LAST TRADE TIME (5-min windows)");
  console.log(
    "═══════════════════════════════════════════════════════════════════\n",
  );

  const timeWindows: Record<string, string[]> = {};
  for (const [wallet, lastTrade] of Object.entries(walletLastTrades)) {
    // Round to 5-minute window
    const windowTime = new Date(
      Math.floor(lastTrade.getTime() / (5 * 60 * 1000)) * (5 * 60 * 1000),
    );
    const windowKey = windowTime.toISOString();
    if (!timeWindows[windowKey]) timeWindows[windowKey] = [];
    timeWindows[windowKey].push(wallet);
  }

  // Sort windows by time descending
  const sortedWindows = Object.entries(timeWindows).sort((a, b) =>
    b[0].localeCompare(a[0]),
  );
  for (const [window, wallets] of sortedWindows) {
    if (wallets.length > 1) {
      console.log(
        `⚠️  ${window} - ${wallets.length} wallets stopped together:`,
      );
    } else {
      console.log(`   ${window}:`);
    }
    wallets.forEach((w) => console.log(`      - ${w}`));
    console.log("");
  }

  // Check for wallets trading the same markets at the same time
  console.log(
    "\n═══════════════════════════════════════════════════════════════════",
  );
  console.log("WALLETS TRADING SAME MARKETS (possible same operator)");
  console.log(
    "═══════════════════════════════════════════════════════════════════\n",
  );

  const marketWallets: Record<string, Set<string>> = {};
  for (const trade of allTrades) {
    if (!marketWallets[trade.market]) marketWallets[trade.market] = new Set();
    marketWallets[trade.market].add(trade.wallet);
  }

  // Find markets with multiple wallets
  const sharedMarkets = Object.entries(marketWallets)
    .filter(([_, wallets]) => wallets.size > 1)
    .sort((a, b) => b[1].size - a[1].size);

  for (const [market, wallets] of sharedMarkets.slice(0, 10)) {
    console.log(`Market: ${market.slice(0, 50)}`);
    console.log(
      `  Wallets (${wallets.size}): ${Array.from(wallets).join(", ")}`,
    );
    console.log("");
  }

  // Look for synchronized trading (trades within seconds of each other)
  console.log(
    "\n═══════════════════════════════════════════════════════════════════",
  );
  console.log("SYNCHRONIZED TRADES (within 30 seconds - likely same operator)");
  console.log(
    "═══════════════════════════════════════════════════════════════════\n",
  );

  const syncGroups: { time: Date; wallets: string[]; market: string }[] = [];
  for (let i = 0; i < allTrades.length; i++) {
    const trade = allTrades[i];
    const nearbyTrades = allTrades.filter(
      (t) =>
        t.wallet !== trade.wallet &&
        t.market === trade.market &&
        Math.abs(t.timestamp.getTime() - trade.timestamp.getTime()) < 30000,
    );

    if (nearbyTrades.length > 0) {
      const wallets = [trade.wallet, ...nearbyTrades.map((t) => t.wallet)];
      // Avoid duplicates
      const key = `${trade.market}-${Math.floor(trade.timestamp.getTime() / 30000)}`;
      if (
        !syncGroups.find(
          (g) => `${g.market}-${Math.floor(g.time.getTime() / 30000)}` === key,
        )
      ) {
        syncGroups.push({
          time: trade.timestamp,
          wallets,
          market: trade.market,
        });
      }
    }
  }

  if (syncGroups.length === 0) {
    console.log("No synchronized trades detected.");
  } else {
    for (const group of syncGroups.slice(0, 10)) {
      console.log(`${group.time.toISOString()} - ${group.market.slice(0, 40)}`);
      console.log(`  Wallets: ${group.wallets.join(", ")}`);
      console.log("");
    }
  }

  process.exit(0);
}

analyzePatterns();
