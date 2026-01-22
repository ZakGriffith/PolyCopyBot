import { db } from "../src/db/index.js";
import { sql } from "drizzle-orm";

async function createTable() {
  try {
    console.log("Creating trade_archive table...");

    await db.execute(sql`
      CREATE TABLE IF NOT EXISTS trade_archive (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
        session_id varchar(100) NOT NULL,
        session_label varchar(255),
        archived_at timestamp DEFAULT now() NOT NULL,
        mode varchar(20) NOT NULL,
        watched_address varchar(66) NOT NULL,
        watched_address_label varchar(255),
        observed_trade_id varchar(100),
        source_trade_id varchar(255),
        observed_at timestamp NOT NULL,
        market_id varchar(255) NOT NULL,
        market_slug varchar(500),
        market_question text,
        outcome_id varchar(255) NOT NULL,
        outcome_name varchar(255),
        observed_side varchar(10) NOT NULL,
        observed_price numeric(18, 8) NOT NULL,
        observed_size numeric(18, 8) NOT NULL,
        observed_total_value numeric(18, 8) NOT NULL,
        detection_source varchar(20),
        stream_received_at timestamp,
        bot_action varchar(20) NOT NULL,
        skip_reason varchar(100),
        skip_details jsonb,
        skip_source_price numeric(18, 8),
        skip_current_price numeric(18, 8),
        skip_price_deviation numeric(10, 6),
        skip_threshold numeric(5, 2),
        executed_trade_id varchar(100),
        order_id varchar(255),
        executed_at timestamp,
        executed_side varchar(10),
        requested_price numeric(18, 8),
        executed_price numeric(18, 8),
        requested_size numeric(18, 8),
        executed_size numeric(18, 8),
        slippage numeric(10, 6),
        total_cost numeric(18, 8),
        fees numeric(18, 8),
        realized_pnl numeric(18, 8),
        execution_status varchar(50),
        execution_latency_ms integer,
        price_diff_absolute numeric(18, 8),
        price_diff_percent numeric(10, 6),
        fill_rate_percent numeric(10, 6)
      )
    `);
    console.log("Table created!");

    // Create indexes
    console.log("Creating indexes...");
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS trade_archive_session_idx ON trade_archive (session_id)`,
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS trade_archive_archived_at_idx ON trade_archive (archived_at)`,
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS trade_archive_mode_idx ON trade_archive (mode)`,
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS trade_archive_bot_action_idx ON trade_archive (bot_action)`,
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS trade_archive_observed_at_idx ON trade_archive (observed_at)`,
    );
    await db.execute(
      sql`CREATE INDEX IF NOT EXISTS trade_archive_watched_address_idx ON trade_archive (watched_address)`,
    );
    console.log("Indexes created!");

    console.log("✅ trade_archive table ready!");
    process.exit(0);
  } catch (error) {
    console.error("Error:", error);
    process.exit(1);
  }
}

createTable();
