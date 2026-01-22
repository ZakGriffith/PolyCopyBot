import * as fs from "fs";

// Read and parse CSV
const csvPath =
  "C:\\Users\\zakgr\\polybot\\polybot_trades_export_2026-01-17(4).csv";
const content = fs.readFileSync(csvPath, "utf-8");
const lines = content.split("\n");
const headers = lines[0].split(",");

// Find column indices
const detectionDelayIdx = headers.indexOf("Detection_Delay_Ms");
const botRecordedIdx = headers.indexOf("Bot_Recorded_At");
const whaleTimeIdx = headers.indexOf("Whale_Trade_Time");
const walletIdx = headers.indexOf("Watched_Label");

console.log(`Detection_Delay_Ms column index: ${detectionDelayIdx}`);
console.log(`Total rows: ${lines.length - 1}\n`);

// Parse data
interface TradeRow {
  whaleTime: Date;
  botRecorded: Date;
  detectionDelay: number;
  wallet: string;
  rowNum: number;
}

const trades: TradeRow[] = [];

for (let i = 1; i < lines.length; i++) {
  const line = lines[i];
  if (!line.trim()) continue;

  // Simple CSV parse (doesn't handle quoted commas perfectly but good enough)
  const cols = line.split(",");

  const detectionDelay = parseFloat(cols[detectionDelayIdx]);
  const whaleTime = cols[whaleTimeIdx];
  const botRecorded = cols[botRecordedIdx];
  const wallet = cols[walletIdx];

  if (
    !isNaN(detectionDelay) &&
    detectionDelay > 0 &&
    whaleTime &&
    botRecorded
  ) {
    trades.push({
      whaleTime: new Date(whaleTime),
      botRecorded: new Date(botRecorded),
      detectionDelay,
      wallet,
      rowNum: i + 1,
    });
  }
}

console.log(`Parsed ${trades.length} trades with valid detection delays\n`);

// Sort by bot recorded time
trades.sort((a, b) => a.botRecorded.getTime() - b.botRecorded.getTime());

// Group trades by poll cycle (trades recorded within 500ms of each other are same cycle)
interface PollCycle {
  startTime: Date;
  trades: TradeRow[];
  minDelay: number;
  maxDelay: number;
  avgDelay: number;
}

const cycles: PollCycle[] = [];
let currentCycle: TradeRow[] = [];

for (const trade of trades) {
  if (currentCycle.length === 0) {
    currentCycle.push(trade);
  } else {
    const lastTrade = currentCycle[currentCycle.length - 1];
    const gap = trade.botRecorded.getTime() - lastTrade.botRecorded.getTime();

    // If gap > 2 seconds, it's a new poll cycle
    if (gap > 2000) {
      // Save current cycle
      const delays = currentCycle.map((t) => t.detectionDelay);
      cycles.push({
        startTime: currentCycle[0].botRecorded,
        trades: currentCycle,
        minDelay: Math.min(...delays),
        maxDelay: Math.max(...delays),
        avgDelay: delays.reduce((a, b) => a + b, 0) / delays.length,
      });
      currentCycle = [trade];
    } else {
      currentCycle.push(trade);
    }
  }
}

// Don't forget the last cycle
if (currentCycle.length > 0) {
  const delays = currentCycle.map((t) => t.detectionDelay);
  cycles.push({
    startTime: currentCycle[0].botRecorded,
    trades: currentCycle,
    minDelay: Math.min(...delays),
    maxDelay: Math.max(...delays),
    avgDelay: delays.reduce((a, b) => a + b, 0) / delays.length,
  });
}

console.log(`Found ${cycles.length} poll cycles\n`);

console.log(
  "═══════════════════════════════════════════════════════════════════",
);
console.log("POLL CYCLE ANALYSIS (showing first 20 cycles)");
console.log(
  "═══════════════════════════════════════════════════════════════════\n",
);

for (let i = 0; i < Math.min(20, cycles.length); i++) {
  const cycle = cycles[i];
  console.log(`Cycle ${i + 1}: ${cycle.startTime.toISOString()}`);
  console.log(`  Trades: ${cycle.trades.length}`);
  console.log(`  Min Delay: ${(cycle.minDelay / 1000).toFixed(1)}s`);
  console.log(`  Max Delay: ${(cycle.maxDelay / 1000).toFixed(1)}s`);
  console.log(`  Avg Delay: ${(cycle.avgDelay / 1000).toFixed(1)}s`);
  console.log(
    `  Spread: ${((cycle.maxDelay - cycle.minDelay) / 1000).toFixed(1)}s`,
  );
  console.log("");
}

// Show delay progression within a single cycle
console.log(
  "═══════════════════════════════════════════════════════════════════",
);
console.log("DELAY PROGRESSION WITHIN A SINGLE POLL CYCLE (Cycle 5)");
console.log(
  "═══════════════════════════════════════════════════════════════════\n",
);

if (cycles.length >= 5) {
  const sampleCycle = cycles[4];
  // Sort by whale trade time within cycle
  const sortedByWhaleTime = [...sampleCycle.trades].sort(
    (a, b) => a.whaleTime.getTime() - b.whaleTime.getTime(),
  );

  console.log("Sorted by WHALE TRADE TIME (oldest trade first):");
  for (const t of sortedByWhaleTime) {
    console.log(
      `  Whale: ${t.whaleTime.toISOString().slice(11, 19)} | Bot: ${t.botRecorded.toISOString().slice(11, 19)} | Delay: ${(t.detectionDelay / 1000).toFixed(1)}s | ${t.wallet}`,
    );
  }
}

// Summary stats
console.log(
  "\n═══════════════════════════════════════════════════════════════════",
);
console.log("OVERALL STATISTICS");
console.log(
  "═══════════════════════════════════════════════════════════════════\n",
);

const allDelays = trades.map((t) => t.detectionDelay);
allDelays.sort((a, b) => a - b);

const p50 = allDelays[Math.floor(allDelays.length * 0.5)];
const p90 = allDelays[Math.floor(allDelays.length * 0.9)];
const p99 = allDelays[Math.floor(allDelays.length * 0.99)];

console.log(`Total trades analyzed: ${trades.length}`);
console.log(`Min delay: ${(Math.min(...allDelays) / 1000).toFixed(1)}s`);
console.log(`Max delay: ${(Math.max(...allDelays) / 1000).toFixed(1)}s`);
console.log(`P50 (median): ${(p50 / 1000).toFixed(1)}s`);
console.log(`P90: ${(p90 / 1000).toFixed(1)}s`);
console.log(`P99: ${(p99 / 1000).toFixed(1)}s`);
console.log(
  `Avg delay: ${(allDelays.reduce((a, b) => a + b, 0) / allDelays.length / 1000).toFixed(1)}s`,
);

// Check cycle gaps
console.log(
  "\n═══════════════════════════════════════════════════════════════════",
);
console.log("GAPS BETWEEN POLL CYCLES (first 15)");
console.log(
  "═══════════════════════════════════════════════════════════════════\n",
);

for (let i = 1; i < Math.min(15, cycles.length); i++) {
  const gap = cycles[i].startTime.getTime() - cycles[i - 1].startTime.getTime();
  console.log(`Cycle ${i} -> ${i + 1}: ${(gap / 1000).toFixed(1)}s gap`);
}
