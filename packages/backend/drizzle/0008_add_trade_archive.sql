CREATE TABLE IF NOT EXISTS "stream_trader_watchlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trader" varchar(66) NOT NULL,
	"label" varchar(255),
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "stream_trades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"stream_trade_id" varchar(255) NOT NULL,
	"trader" varchar(66) NOT NULL,
	"maker" varchar(66),
	"taker" varchar(66),
	"market_id" varchar(255) NOT NULL,
	"asset_id" varchar(255) NOT NULL,
	"side" varchar(10) NOT NULL,
	"price" numeric(18, 8) NOT NULL,
	"size" numeric(18, 8) NOT NULL,
	"executed_at" timestamp NOT NULL,
	"received_at" timestamp NOT NULL,
	"raw_data" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "trade_archive" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" varchar(100) NOT NULL,
	"session_label" varchar(255),
	"archived_at" timestamp DEFAULT now() NOT NULL,
	"mode" varchar(20) NOT NULL,
	"watched_address" varchar(66) NOT NULL,
	"watched_address_label" varchar(255),
	"observed_trade_id" varchar(100),
	"source_trade_id" varchar(255),
	"observed_at" timestamp NOT NULL,
	"market_id" varchar(255) NOT NULL,
	"market_slug" varchar(500),
	"market_question" text,
	"outcome_id" varchar(255) NOT NULL,
	"outcome_name" varchar(255),
	"observed_side" varchar(10) NOT NULL,
	"observed_price" numeric(18, 8) NOT NULL,
	"observed_size" numeric(18, 8) NOT NULL,
	"observed_total_value" numeric(18, 8) NOT NULL,
	"detection_source" varchar(20),
	"stream_received_at" timestamp,
	"bot_action" varchar(20) NOT NULL,
	"skip_reason" varchar(100),
	"skip_details" jsonb,
	"skip_source_price" numeric(18, 8),
	"skip_current_price" numeric(18, 8),
	"skip_price_deviation" numeric(10, 6),
	"skip_threshold" numeric(5, 2),
	"executed_trade_id" varchar(100),
	"order_id" varchar(255),
	"executed_at" timestamp,
	"executed_side" varchar(10),
	"requested_price" numeric(18, 8),
	"executed_price" numeric(18, 8),
	"requested_size" numeric(18, 8),
	"executed_size" numeric(18, 8),
	"slippage" numeric(10, 6),
	"total_cost" numeric(18, 8),
	"fees" numeric(18, 8),
	"realized_pnl" numeric(18, 8),
	"execution_status" varchar(50),
	"execution_latency_ms" integer,
	"price_diff_absolute" numeric(18, 8),
	"price_diff_percent" numeric(10, 6),
	"fill_rate_percent" numeric(10, 6)
);
--> statement-breakpoint
ALTER TABLE "executed_trades" ALTER COLUMN "execution_intent_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "executed_trades" ALTER COLUMN "observed_trade_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "skipped_trades" ALTER COLUMN "observed_trade_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "watched_addresses" ALTER COLUMN "price_deviation_threshold" SET DEFAULT '7.00';--> statement-breakpoint
ALTER TABLE "observed_trades" ADD COLUMN "stream_received_at" timestamp;--> statement-breakpoint
ALTER TABLE "watched_addresses" ADD COLUMN "mirror_whale_usd_percent_override" numeric(5, 2);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stream_trader_watchlist_trader_idx" ON "stream_trader_watchlist" USING btree ("trader");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "stream_trades_stream_trade_id_idx" ON "stream_trades" USING btree ("stream_trade_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stream_trades_trader_idx" ON "stream_trades" USING btree ("trader");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stream_trades_asset_idx" ON "stream_trades" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "stream_trades_executed_at_idx" ON "stream_trades" USING btree ("executed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trade_archive_session_idx" ON "trade_archive" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trade_archive_archived_at_idx" ON "trade_archive" USING btree ("archived_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trade_archive_mode_idx" ON "trade_archive" USING btree ("mode");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trade_archive_bot_action_idx" ON "trade_archive" USING btree ("bot_action");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trade_archive_observed_at_idx" ON "trade_archive" USING btree ("observed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "trade_archive_watched_address_idx" ON "trade_archive" USING btree ("watched_address");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "executed_trades_intent_unique_idx" ON "executed_trades" USING btree ("execution_intent_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "skipped_trades_observed_unique_idx" ON "skipped_trades" USING btree ("observed_trade_id");