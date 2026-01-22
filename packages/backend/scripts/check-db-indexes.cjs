// Quick sanity checks for DB schema invariants we rely on at runtime.
// Usage:
//   node scripts/check-db-indexes.cjs

require("dotenv").config({ path: ".env" });
const postgres = require("postgres");

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");

async function main() {
  const sql = postgres(DATABASE_URL, { max: 1 });
  try {
    const migrations = await sql.unsafe(
      "select * from drizzle.__drizzle_migrations order by id asc",
    );
    console.log("last_migration", migrations[migrations.length - 1]);

    const idx = await sql.unsafe(
      "select indexname from pg_indexes where tablename = 'executed_trades' and indexname = 'executed_trades_intent_unique_idx'",
    );
    console.log("executed_trades_intent_unique_idx_exists", idx.length > 0);

    const threshold = await sql.unsafe(
      "select column_name, is_nullable, column_default from information_schema.columns where table_name='watched_addresses' and column_name='price_deviation_threshold'",
    );
    console.log("watched_addresses.price_deviation_threshold", threshold[0]);

    const observedTradeNullable = await sql.unsafe(
      "select column_name, is_nullable from information_schema.columns where table_name='executed_trades' and column_name='observed_trade_id'",
    );
    console.log("executed_trades.observed_trade_id", observedTradeNullable[0]);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
