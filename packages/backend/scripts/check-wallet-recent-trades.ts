import { db } from "../src/db";
import { watchedAddresses } from "../src/db/schema";

const DATA_API = "https://data-api.polymarket.com";

async function checkRecentTrades() {
  const wallets = await db.select().from(watchedAddresses);
  console.log(
    `Checking ${wallets.length} wallets for trades in last 2 hours...\n`,
  );

  const twoHoursAgo = Date.now() - 2 * 60 * 60 * 1000;
  let foundAny = false;

  for (const wallet of wallets) {
    const walletName = wallet.label || wallet.address.slice(0, 10);
    const proxyAddress = wallet.proxyWallet || wallet.address;
    const status = wallet.isActive
      ? wallet.executionEnabled
        ? "ACTIVE"
        : "PAUSED"
      : "INACTIVE";

    try {
      // Use same endpoint as watcher service
      const url = `${DATA_API}/activity?user=${proxyAddress}&limit=20`;
      const res = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
      });

      if (!res.ok) {
        console.log(`[${walletName}] API error: ${res.status}`);
        continue;
      }

      const data = await res.json();
      const trades = (data.value || data).filter(
        (item: any) => item.type === "TRADE",
      );
      foundAny =
        processTradeData(
          trades,
          walletName,
          wallet.address,
          proxyAddress,
          status,
          twoHoursAgo,
        ) || foundAny;
    } catch (e: any) {
      console.log(`[${walletName}] Error: ${e.message}`);
    }
  }

  console.log("\n");
  if (!foundAny) {
    console.log(
      "╔════════════════════════════════════════════════════════════════════╗",
    );
    console.log(
      "║  NO TRADES FOUND in the last 2 hours from any watched wallet       ║",
    );
    console.log(
      "╚════════════════════════════════════════════════════════════════════╝",
    );
  }

  process.exit(0);
}

function parseTimestamp(ts: any): number {
  if (typeof ts === "number") {
    // Unix timestamp - if less than year 2000 in ms, it's seconds
    return ts < 946684800000 ? ts * 1000 : ts;
  }
  return new Date(ts).getTime();
}

function processTradeData(
  trades: any[],
  walletName: string,
  address: string,
  proxyAddress: string,
  status: string,
  twoHoursAgo: number,
): boolean {
  if (!Array.isArray(trades)) trades = [];

  const recentTrades = trades.filter((t: any) => {
    const timestamp = t.timestamp || t.createdAt || t.created_at;
    if (!timestamp) return false;
    const tradeTime = parseTimestamp(timestamp);
    return tradeTime > twoHoursAgo;
  });

  if (recentTrades.length > 0) {
    console.log(
      "═══════════════════════════════════════════════════════════════════",
    );
    console.log(`WALLET: ${walletName} [${status}]`);
    console.log(`Address: ${address}`);
    console.log(`Proxy: ${proxyAddress}`);
    console.log(`Recent trades (last 2 hours): ${recentTrades.length}`);
    for (const t of recentTrades.slice(0, 5)) {
      const time = new Date(parseTimestamp(t.timestamp || t.createdAt));
      const tradeType = t.type || "UNKNOWN";
      const side = t.side || "";
      const price = t.price || "?";
      const size = t.size || t.usdcSize || "?";
      const market = t.title || t.slug || t.conditionId || "Unknown";
      const outcome = t.outcome || "";
      console.log(`  - ${time.toISOString()}`);
      console.log(
        `    ${tradeType} ${side} ${outcome} @ ${price} | Size: ${size}`,
      );
      console.log(`    Market: ${String(market).slice(0, 60)}`);
    }
    console.log("");
    return true;
  } else {
    // Show last trade for context
    if (trades.length > 0) {
      const lastTrade = trades[0];
      const lastTime = new Date(
        parseTimestamp(lastTrade.timestamp || lastTrade.createdAt),
      );
      const hoursAgo = (
        (Date.now() - lastTime.getTime()) /
        (1000 * 60 * 60)
      ).toFixed(1);
      console.log(
        `[${walletName}] No trades in 2h - last trade was ${hoursAgo} hours ago at ${lastTime.toISOString()}`,
      );
    } else {
      console.log(`[${walletName}] No trade history found via API`);
    }
    return false;
  }
}

checkRecentTrades();
