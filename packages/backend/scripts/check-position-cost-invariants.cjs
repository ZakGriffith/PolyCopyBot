// Validates key position accounting invariants:
// - For each open position: total_cost ~= size * average_entry_price
// - Global openPositionsCost (API) matches SUM(total_cost) over open positions
//
// Usage:
//   node scripts/check-position-cost-invariants.cjs

require("dotenv").config({ path: ".env" });
const postgres = require("postgres");

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");

async function main() {
  const sql = postgres(DATABASE_URL, { max: 1 });
  try {
    const sys = await (
      await fetch("http://localhost:3001/api/system/status")
    ).json();
    const openCostApi = Number(sys?.data?.globalPnl?.openPositionsCost || 0);

    const rows = await sql.unsafe(
      "select id, watched_address_id, market_id, outcome_id, " +
        "size::numeric as size, average_entry_price::numeric as avg, total_cost::numeric as cost " +
        "from positions where is_open = true",
    );

    let sumCost = 0;
    const bad = [];

    for (const r of rows) {
      const size = Number(r.size);
      const avg = Number(r.avg);
      const cost = Number(r.cost);
      sumCost += cost;

      const expected = size * avg;
      const diff = Math.abs(cost - expected);
      if (diff > 1e-6) {
        bad.push({
          id: r.id,
          watchedAddressId: r.watched_address_id,
          marketId: r.market_id,
          outcomeId: r.outcome_id,
          size,
          avg,
          cost,
          expected,
          diff,
        });
      }
    }

    console.log({
      openPositions: rows.length,
      sumCost: sumCost.toFixed(8),
      openCostApi: openCostApi.toFixed(8),
      delta: (sumCost - openCostApi).toFixed(8),
      badCount: bad.length,
    });

    if (bad.length) {
      console.log("bad_examples", bad.slice(0, 10));
    }
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
