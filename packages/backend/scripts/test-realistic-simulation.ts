/**
 * Test the Realistic Dry-Run Simulation
 *
 * This script simulates the adverse selection logic to verify it's working correctly.
 * Run: npx tsx scripts/test-realistic-simulation.ts
 */

console.log("=".repeat(80));
console.log("TESTING REALISTIC DRY-RUN SIMULATION");
console.log("=".repeat(80));
console.log();

// Simulate the adverse selection logic (same as in polymarket-client.ts)
function simulateTrade(params: {
  side: "BUY" | "SELL";
  requestedPrice: number;
  currentPrice: number;
  size: number;
}): {
  didFill: boolean;
  fillRatio: number;
  fillPrice: number;
  priceMovementPct: number;
  isUnfavorable: boolean;
  fillProbability: number;
} {
  const { side, requestedPrice, currentPrice, size } = params;
  const isBuy = side === "BUY";

  // Calculate price movement
  const priceMovementPct =
    ((currentPrice - requestedPrice) / requestedPrice) * 100;

  // BUY: price UP is bad, SELL: price DOWN is bad
  const isUnfavorable = isBuy ? priceMovementPct > 0 : priceMovementPct < 0;

  let fillProbability: number;
  let simulatedFillPrice: number;

  if (isUnfavorable) {
    fillProbability = 0.95;
    simulatedFillPrice = currentPrice;
  } else {
    const favorableMovePct = Math.abs(priceMovementPct);
    if (favorableMovePct < 1) {
      fillProbability = 0.9;
    } else if (favorableMovePct < 3) {
      fillProbability = 0.75;
    } else if (favorableMovePct < 5) {
      fillProbability = 0.6;
    } else {
      fillProbability = 0.4;
    }
    simulatedFillPrice = requestedPrice + (currentPrice - requestedPrice) * 0.4;
  }

  const fillRoll = Math.random();
  const didFill = fillRoll < fillProbability;

  let fillRatio = 1.0;
  if (didFill) {
    const tradeValueUsd = size * currentPrice;
    if (tradeValueUsd > 100) {
      fillRatio = 0.7 + Math.random() * 0.3;
    } else if (tradeValueUsd > 50) {
      fillRatio = 0.85 + Math.random() * 0.15;
    } else {
      fillRatio = 0.95 + Math.random() * 0.05;
    }
  } else {
    fillRatio = 0;
  }

  return {
    didFill,
    fillRatio,
    fillPrice: simulatedFillPrice,
    priceMovementPct,
    isUnfavorable,
    fillProbability,
  };
}

// Test scenarios
const scenarios = [
  {
    name: "BUY - Price dropped 5% (favorable)",
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.475,
    size: 10,
  },
  {
    name: "BUY - Price dropped 2% (favorable)",
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.49,
    size: 10,
  },
  {
    name: "BUY - Price rose 3% (unfavorable)",
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.515,
    size: 10,
  },
  {
    name: "BUY - Price rose 8% (unfavorable)",
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.54,
    size: 10,
  },
  {
    name: "SELL - Price rose 5% (favorable)",
    side: "SELL" as const,
    requestedPrice: 0.5,
    currentPrice: 0.525,
    size: 10,
  },
  {
    name: "SELL - Price dropped 4% (unfavorable)",
    side: "SELL" as const,
    requestedPrice: 0.5,
    currentPrice: 0.48,
    size: 10,
  },
  {
    name: "Large BUY ($150) - Price stable",
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.505,
    size: 300,
  },
];

console.log("📊 INDIVIDUAL SCENARIO TESTS");
console.log("-".repeat(80));

for (const scenario of scenarios) {
  const result = simulateTrade(scenario);
  console.log(`\n${scenario.name}:`);
  console.log(
    `  Requested: $${scenario.requestedPrice.toFixed(3)} × ${scenario.size} = $${(scenario.requestedPrice * scenario.size).toFixed(2)}`,
  );
  console.log(`  Current:   $${scenario.currentPrice.toFixed(3)}`);
  console.log(
    `  Movement:  ${result.priceMovementPct >= 0 ? "+" : ""}${result.priceMovementPct.toFixed(2)}% (${result.isUnfavorable ? "UNFAVORABLE" : "FAVORABLE"})`,
  );
  console.log(`  Fill prob: ${(result.fillProbability * 100).toFixed(0)}%`);
  console.log(
    `  Result:    ${result.didFill ? `FILLED ${(result.fillRatio * 100).toFixed(0)}% @ $${result.fillPrice.toFixed(4)}` : "DID NOT FILL"}`,
  );
}

// Monte Carlo simulation
console.log("\n");
console.log("=".repeat(80));
console.log("📊 MONTE CARLO SIMULATION (1000 trades each scenario)");
console.log("=".repeat(80));

const monteCarloScenarios = [
  {
    name: "BUY - 5% favorable move",
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.475,
    size: 10,
  },
  {
    name: "BUY - 2% favorable move",
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.49,
    size: 10,
  },
  {
    name: "BUY - 3% unfavorable move",
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.515,
    size: 10,
  },
  {
    name: "SELL - 5% favorable move",
    side: "SELL" as const,
    requestedPrice: 0.5,
    currentPrice: 0.525,
    size: 10,
  },
  {
    name: "SELL - 3% unfavorable move",
    side: "SELL" as const,
    requestedPrice: 0.5,
    currentPrice: 0.485,
    size: 10,
  },
];

for (const scenario of monteCarloScenarios) {
  let fills = 0;
  let totalFillRatio = 0;
  let totalPnL = 0;
  const N = 1000;

  for (let i = 0; i < N; i++) {
    const result = simulateTrade(scenario);
    if (result.didFill) {
      fills++;
      totalFillRatio += result.fillRatio;

      // Calculate P/L
      const filledSize = scenario.size * result.fillRatio;
      if (scenario.side === "BUY") {
        // P/L = (current market value) - (what we paid)
        // Assume we sell at current price later
        const cost = filledSize * result.fillPrice;
        const value = filledSize * scenario.currentPrice;
        totalPnL += value - cost;
      } else {
        // For SELL, P/L = (what we received) - (what we could have gotten at whale's price)
        const received = filledSize * result.fillPrice;
        const couldHaveGotten = filledSize * scenario.requestedPrice;
        totalPnL += received - couldHaveGotten;
      }
    }
  }

  const fillRate = (fills / N) * 100;
  const avgFillRatio = fills > 0 ? (totalFillRatio / fills) * 100 : 0;
  const avgPnL = totalPnL / N;

  console.log(`\n${scenario.name}:`);
  console.log(
    `  Fill rate: ${fillRate.toFixed(1)}% (${fills}/${N} orders filled)`,
  );
  console.log(`  Avg fill ratio when filled: ${avgFillRatio.toFixed(1)}%`);
  console.log(`  Avg P/L per trade: $${avgPnL.toFixed(4)}`);
  console.log(
    `  Expected vs theoretical: Fill prob = ${scenario.currentPrice < scenario.requestedPrice && scenario.side === "BUY" ? "40-90%" : "95%"}`,
  );
}

// Compare old vs new simulation
console.log("\n");
console.log("=".repeat(80));
console.log("📊 OLD vs NEW SIMULATION COMPARISON");
console.log("=".repeat(80));

function simulateOldWay(scenario: {
  side: string;
  requestedPrice: number;
  currentPrice: number;
  size: number;
}) {
  // Old simulation: 100% fill at current price, no adverse selection
  return {
    didFill: true,
    fillRatio: 1.0,
    fillPrice: scenario.currentPrice,
  };
}

const comparisonScenarios = [
  // Mix of favorable and unfavorable scenarios based on real data distribution
  // 48% of BUYs are unfavorable, 27% of SELLs are unfavorable
  ...Array(48).fill({
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.53,
    size: 10,
  }), // BUY unfavorable
  ...Array(52).fill({
    side: "BUY" as const,
    requestedPrice: 0.5,
    currentPrice: 0.47,
    size: 10,
  }), // BUY favorable
  ...Array(27).fill({
    side: "SELL" as const,
    requestedPrice: 0.5,
    currentPrice: 0.47,
    size: 10,
  }), // SELL unfavorable
  ...Array(73).fill({
    side: "SELL" as const,
    requestedPrice: 0.5,
    currentPrice: 0.53,
    size: 10,
  }), // SELL favorable
];

let oldTotalPnL = 0;
let newTotalPnL = 0;
let newFills = 0;

for (const scenario of comparisonScenarios) {
  // Old simulation
  const oldResult = simulateOldWay(scenario);
  const oldFilledSize = scenario.size * oldResult.fillRatio;
  if (scenario.side === "BUY") {
    oldTotalPnL +=
      oldFilledSize * (scenario.currentPrice - oldResult.fillPrice);
  } else {
    oldTotalPnL +=
      oldFilledSize * (oldResult.fillPrice - scenario.requestedPrice);
  }

  // New simulation
  const newResult = simulateTrade(scenario);
  if (newResult.didFill) {
    newFills++;
    const newFilledSize = scenario.size * newResult.fillRatio;
    if (scenario.side === "BUY") {
      newTotalPnL +=
        newFilledSize * (scenario.currentPrice - newResult.fillPrice);
    } else {
      newTotalPnL +=
        newFilledSize * (newResult.fillPrice - scenario.requestedPrice);
    }
  }
}

console.log(
  `\nSimulated ${comparisonScenarios.length} trades (realistic distribution):`,
);
console.log();
console.log("OLD SIMULATION (100% fill, no adverse selection):");
console.log(`  Fill rate: 100%`);
console.log(`  Total P/L: $${oldTotalPnL.toFixed(2)}`);
console.log(
  `  Avg P/L per trade: $${(oldTotalPnL / comparisonScenarios.length).toFixed(4)}`,
);
console.log();
console.log("NEW SIMULATION (adverse selection + partial fills):");
console.log(
  `  Fill rate: ${((newFills / comparisonScenarios.length) * 100).toFixed(1)}%`,
);
console.log(`  Total P/L: $${newTotalPnL.toFixed(2)}`);
console.log(
  `  Avg P/L per trade: $${(newTotalPnL / comparisonScenarios.length).toFixed(4)}`,
);
console.log();
console.log(
  `  Difference: $${(newTotalPnL - oldTotalPnL).toFixed(2)} (${(((newTotalPnL - oldTotalPnL) / Math.abs(oldTotalPnL)) * 100).toFixed(1)}%)`,
);

console.log("\n" + "=".repeat(80));
console.log("✅ Simulation test complete!");
console.log("=".repeat(80));

process.exit(0);
