import * as fs from "fs";

const csvPath =
  "C:\\Users\\zakgr\\polybot\\polybot_trades_export_2026-01-17(4).csv";
const content = fs.readFileSync(csvPath, "utf-8");
const lines = content.split("\n");
const headers = lines[0].split(",");

const detectionDelayIdx = headers.indexOf("Detection_Delay_Ms");
const botRecordedIdx = headers.indexOf("Bot_Recorded_At");
const whaleTimeIdx = headers.indexOf("Whale_Trade_Time");
const walletIdx = headers.indexOf("Watched_Label");

interface TradeRow {
  whaleTime: Date;
  botRecorded: Date;
  detectionDelay: number;
  wallet: string;
}

const trades: TradeRow[] = [];

for (let i = 1; i < lines.length; i++) {
  const cols = lines[i].split(",");
  const detectionDelay = parseFloat(cols[detectionDelayIdx]);
  const whaleTime = cols[whaleTimeIdx];
  const botRecorded = cols[botRecordedIdx];
  const wallet = cols[walletIdx];

  // Only include trades with reasonable delays (< 120 seconds) to filter out old re-observations
  if (
    !isNaN(detectionDelay) &&
    detectionDelay > 0 &&
    detectionDelay < 120000 &&
    whaleTime &&
    botRecorded
  ) {
    trades.push({
      whaleTime: new Date(whaleTime),
      botRecorded: new Date(botRecorded),
      detectionDelay,
      wallet,
    });
  }
}

console.log(`Filtered to ${trades.length} trades with delays < 2 minutes\n`);

// Sort by botRecorded time
trades.sort((a, b) => a.botRecorded.getTime() - b.botRecorded.getTime());

// Group into poll cycles (trades within 1 second are same cycle)
interface Cycle {
  botRecorded: Date;
  trades: TradeRow[];
}

const cycles: Cycle[] = [];
let currentCycle: TradeRow[] = [];

for (const trade of trades) {
  if (currentCycle.length === 0) {
    currentCycle.push(trade);
  } else {
    const gap =
      trade.botRecorded.getTime() -
      currentCycle[currentCycle.length - 1].botRecorded.getTime();
    if (gap > 1000) {
      cycles.push({
        botRecorded: currentCycle[0].botRecorded,
        trades: currentCycle,
      });
      currentCycle = [trade];
    } else {
      currentCycle.push(trade);
    }
  }
}
if (currentCycle.length > 0) {
  cycles.push({
    botRecorded: currentCycle[0].botRecorded,
    trades: currentCycle,
  });
}

console.log(`Found ${cycles.length} poll cycles\n`);

// Show a sample cycle with multiple trades
console.log(
  "═══════════════════════════════════════════════════════════════════",
);
console.log("EXAMPLE: How delays grow within a single poll cycle");
console.log(
  "═══════════════════════════════════════════════════════════════════\n",
);

// Find a cycle with 3+ trades
const sampleCycle = cycles.find((c) => c.trades.length >= 3);
if (sampleCycle) {
  const sorted = [...sampleCycle.trades].sort(
    (a, b) => a.whaleTime.getTime() - b.whaleTime.getTime(),
  );
  console.log(`Poll cycle at: ${sampleCycle.botRecorded.toISOString()}`);
  console.log(`Trades in this batch: ${sorted.length}\n`);
  console.log(
    "Whale Trade Time       | Bot Recorded           | Delay (sec) | Wallet",
  );
  console.log(
    "─────────────────────────────────────────────────────────────────────────",
  );
  for (const t of sorted) {
    console.log(
      `${t.whaleTime.toISOString().slice(11, 23)} | ${t.botRecorded.toISOString().slice(11, 23)} | ${(t.detectionDelay / 1000).toFixed(1).padStart(7)} s  | ${t.wallet}`,
    );
  }
  console.log(
    "\n⬆️ Oldest whale trade has LONGEST delay (waited longest to be detected)",
  );
  console.log("⬇️ Newest whale trade has SHORTEST delay (just happened)");
}

// Show the pattern across multiple cycles
console.log(
  "\n═══════════════════════════════════════════════════════════════════",
);
console.log("PATTERN: Min/Max delays across consecutive poll cycles");
console.log(
  "═══════════════════════════════════════════════════════════════════\n",
);

// Show 15 consecutive cycles
const start = Math.max(0, cycles.length - 30);
for (let i = start; i < Math.min(start + 15, cycles.length); i++) {
  const c = cycles[i];
  const delays = c.trades.map((t) => t.detectionDelay / 1000);
  const min = Math.min(...delays).toFixed(1);
  const max = Math.max(...delays).toFixed(1);
  const bar = "█".repeat(Math.round(Math.max(...delays) / 2));
  console.log(
    `Cycle ${i + 1}: ${min.padStart(5)}s - ${max.padStart(5)}s | ${bar}`,
  );
}

// Calculate average cycle-to-cycle gap
const gaps = [];
for (let i = 1; i < cycles.length; i++) {
  gaps.push(
    cycles[i].botRecorded.getTime() - cycles[i - 1].botRecorded.getTime(),
  );
}
const avgGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;

console.log(
  "\n═══════════════════════════════════════════════════════════════════",
);
console.log("WHY THIS HAPPENS");
console.log(
  "═══════════════════════════════════════════════════════════════════\n",
);
console.log(
  `Your polling interval appears to be ~${(avgGap / 1000).toFixed(1)} seconds`,
);
console.log("");
console.log("Each poll cycle:");
console.log('1. Bot asks Polymarket API: "Give me recent trades for wallet X"');
console.log("2. API returns trades from the LAST ~30-60 seconds");
console.log("3. Oldest trade in batch → happened 30-60s ago → LONG delay");
console.log("4. Newest trade in batch → just happened → SHORT delay");
console.log('5. Next poll cycle starts fresh → delays "reset" to short again');
console.log("");
console.log("This is EXPECTED behavior with polling. To minimize:");
console.log("• Reduce polling interval (you have 500ms, which is good)");
console.log("• Enable WebSocket trade stream for real-time detection");
