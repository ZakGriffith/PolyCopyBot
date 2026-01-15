CREATE TABLE IF NOT EXISTS "executed_trades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"execution_intent_id" uuid NOT NULL,
	"watched_address_id" uuid NOT NULL,
	"observed_trade_id" uuid NOT NULL,
	"order_id" varchar(255),
	"market_id" varchar(255) NOT NULL,
	"outcome_id" varchar(255) NOT NULL,
	"side" varchar(10) NOT NULL,
	"requested_price" numeric(18, 8) NOT NULL,
	"executed_price" numeric(18, 8),
	"requested_size" numeric(18, 8) NOT NULL,
	"executed_size" numeric(18, 8),
	"slippage" numeric(10, 6),
	"total_cost" numeric(18, 8),
	"fees" numeric(18, 8),
	"status" varchar(50) NOT NULL,
	"execution_latency_ms" integer,
	"raw_response" jsonb,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"executed_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "execution_intents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"observed_trade_id" uuid NOT NULL,
	"watched_address_id" uuid NOT NULL,
	"idempotency_key" varchar(500) NOT NULL,
	"status" varchar(50) DEFAULT 'pending' NOT NULL,
	"market_id" varchar(255) NOT NULL,
	"outcome_id" varchar(255) NOT NULL,
	"side" varchar(10) NOT NULL,
	"source_price" numeric(18, 8) NOT NULL,
	"source_size" numeric(18, 8) NOT NULL,
	"scaled_size" numeric(18, 8) NOT NULL,
	"percent_scale_applied" numeric(5, 2) NOT NULL,
	"price_at_creation" numeric(18, 8),
	"retry_count" integer DEFAULT 0 NOT NULL,
	"max_retries" integer DEFAULT 3 NOT NULL,
	"last_error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"executed_at" timestamp
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "market_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" varchar(255) NOT NULL,
	"slug" varchar(500),
	"question" text,
	"outcomes" jsonb,
	"end_date" timestamp,
	"active" boolean DEFAULT true NOT NULL,
	"raw_data" jsonb,
	"fetched_at" timestamp DEFAULT now() NOT NULL,
	"expires_at" timestamp NOT NULL,
	CONSTRAINT "market_cache_market_id_unique" UNIQUE("market_id")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "observed_trades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"watched_address_id" uuid NOT NULL,
	"source_trade_id" varchar(255) NOT NULL,
	"market_id" varchar(255) NOT NULL,
	"market_slug" varchar(500),
	"market_question" text,
	"outcome_id" varchar(255) NOT NULL,
	"outcome_name" varchar(255),
	"side" varchar(10) NOT NULL,
	"price" numeric(18, 8) NOT NULL,
	"size" numeric(18, 8) NOT NULL,
	"total_value" numeric(18, 8) NOT NULL,
	"executed_at" timestamp NOT NULL,
	"raw_data" jsonb,
	"idempotency_key" varchar(500) NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "pnl_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"watched_address_id" uuid,
	"snapshot_type" varchar(50) NOT NULL,
	"realized_pnl" numeric(18, 8) NOT NULL,
	"unrealized_pnl" numeric(18, 8) NOT NULL,
	"total_pnl" numeric(18, 8) NOT NULL,
	"open_positions_count" integer NOT NULL,
	"total_trades_count" integer NOT NULL,
	"winning_trades_count" integer NOT NULL,
	"losing_trades_count" integer NOT NULL,
	"snapshot_at" timestamp DEFAULT now() NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"watched_address_id" uuid NOT NULL,
	"market_id" varchar(255) NOT NULL,
	"market_slug" varchar(500),
	"market_question" text,
	"outcome_id" varchar(255) NOT NULL,
	"outcome_name" varchar(255),
	"size" numeric(18, 8) DEFAULT '0' NOT NULL,
	"average_entry_price" numeric(18, 8) DEFAULT '0' NOT NULL,
	"total_cost" numeric(18, 8) DEFAULT '0' NOT NULL,
	"realized_pnl" numeric(18, 8) DEFAULT '0' NOT NULL,
	"unrealized_pnl" numeric(18, 8) DEFAULT '0' NOT NULL,
	"last_price" numeric(18, 8),
	"is_open" boolean DEFAULT true NOT NULL,
	"opened_at" timestamp DEFAULT now() NOT NULL,
	"closed_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "skipped_trades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"observed_trade_id" uuid NOT NULL,
	"watched_address_id" uuid NOT NULL,
	"execution_intent_id" uuid,
	"reason" varchar(100) NOT NULL,
	"details" jsonb,
	"source_price" numeric(18, 8) NOT NULL,
	"current_price" numeric(18, 8),
	"price_deviation" numeric(10, 6),
	"threshold_at_time" numeric(5, 2),
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "system_errors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"component" varchar(100) NOT NULL,
	"severity" varchar(20) NOT NULL,
	"error_code" varchar(100),
	"message" text NOT NULL,
	"stack_trace" text,
	"context" jsonb,
	"watched_address_id" uuid,
	"observed_trade_id" uuid,
	"execution_intent_id" uuid,
	"resolved" boolean DEFAULT false NOT NULL,
	"resolved_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "system_state" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" varchar(100) NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"updated_by" varchar(255),
	CONSTRAINT "system_state_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "watched_addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"address" varchar(66) NOT NULL,
	"label" varchar(255),
	"is_active" boolean DEFAULT true NOT NULL,
	"execution_enabled" boolean DEFAULT true NOT NULL,
	"percent_scale" numeric(5, 2) DEFAULT '100.00' NOT NULL,
	"price_deviation_threshold" numeric(5, 2) DEFAULT '2.00' NOT NULL,
	"last_observed_trade_id" varchar(255),
	"last_observed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"removed_at" timestamp
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "executed_trades" ADD CONSTRAINT "executed_trades_execution_intent_id_execution_intents_id_fk" FOREIGN KEY ("execution_intent_id") REFERENCES "public"."execution_intents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "executed_trades" ADD CONSTRAINT "executed_trades_watched_address_id_watched_addresses_id_fk" FOREIGN KEY ("watched_address_id") REFERENCES "public"."watched_addresses"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "executed_trades" ADD CONSTRAINT "executed_trades_observed_trade_id_observed_trades_id_fk" FOREIGN KEY ("observed_trade_id") REFERENCES "public"."observed_trades"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "execution_intents" ADD CONSTRAINT "execution_intents_observed_trade_id_observed_trades_id_fk" FOREIGN KEY ("observed_trade_id") REFERENCES "public"."observed_trades"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "execution_intents" ADD CONSTRAINT "execution_intents_watched_address_id_watched_addresses_id_fk" FOREIGN KEY ("watched_address_id") REFERENCES "public"."watched_addresses"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "observed_trades" ADD CONSTRAINT "observed_trades_watched_address_id_watched_addresses_id_fk" FOREIGN KEY ("watched_address_id") REFERENCES "public"."watched_addresses"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "pnl_snapshots" ADD CONSTRAINT "pnl_snapshots_watched_address_id_watched_addresses_id_fk" FOREIGN KEY ("watched_address_id") REFERENCES "public"."watched_addresses"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "positions" ADD CONSTRAINT "positions_watched_address_id_watched_addresses_id_fk" FOREIGN KEY ("watched_address_id") REFERENCES "public"."watched_addresses"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "skipped_trades" ADD CONSTRAINT "skipped_trades_observed_trade_id_observed_trades_id_fk" FOREIGN KEY ("observed_trade_id") REFERENCES "public"."observed_trades"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "skipped_trades" ADD CONSTRAINT "skipped_trades_watched_address_id_watched_addresses_id_fk" FOREIGN KEY ("watched_address_id") REFERENCES "public"."watched_addresses"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "skipped_trades" ADD CONSTRAINT "skipped_trades_execution_intent_id_execution_intents_id_fk" FOREIGN KEY ("execution_intent_id") REFERENCES "public"."execution_intents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "system_errors" ADD CONSTRAINT "system_errors_watched_address_id_watched_addresses_id_fk" FOREIGN KEY ("watched_address_id") REFERENCES "public"."watched_addresses"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "system_errors" ADD CONSTRAINT "system_errors_observed_trade_id_observed_trades_id_fk" FOREIGN KEY ("observed_trade_id") REFERENCES "public"."observed_trades"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "system_errors" ADD CONSTRAINT "system_errors_execution_intent_id_execution_intents_id_fk" FOREIGN KEY ("execution_intent_id") REFERENCES "public"."execution_intents"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "executed_trades_intent_idx" ON "executed_trades" USING btree ("execution_intent_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "executed_trades_watched_address_idx" ON "executed_trades" USING btree ("watched_address_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "executed_trades_market_idx" ON "executed_trades" USING btree ("market_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "executed_trades_executed_at_idx" ON "executed_trades" USING btree ("executed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "execution_intents_observed_trade_idx" ON "execution_intents" USING btree ("observed_trade_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "execution_intents_status_idx" ON "execution_intents" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "execution_intents_idempotency_idx" ON "execution_intents" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "execution_intents_created_at_idx" ON "execution_intents" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "market_cache_market_id_idx" ON "market_cache" USING btree ("market_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "market_cache_expires_at_idx" ON "market_cache" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "observed_trades_watched_address_idx" ON "observed_trades" USING btree ("watched_address_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "observed_trades_source_trade_idx" ON "observed_trades" USING btree ("source_trade_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "observed_trades_market_idx" ON "observed_trades" USING btree ("market_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "observed_trades_idempotency_idx" ON "observed_trades" USING btree ("idempotency_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "observed_trades_executed_at_idx" ON "observed_trades" USING btree ("executed_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pnl_snapshots_watched_address_idx" ON "pnl_snapshots" USING btree ("watched_address_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pnl_snapshots_snapshot_at_idx" ON "pnl_snapshots" USING btree ("snapshot_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "pnl_snapshots_type_idx" ON "pnl_snapshots" USING btree ("snapshot_type");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "positions_watched_address_idx" ON "positions" USING btree ("watched_address_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "positions_market_outcome_idx" ON "positions" USING btree ("market_id","outcome_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "positions_is_open_idx" ON "positions" USING btree ("is_open");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "positions_unique" ON "positions" USING btree ("watched_address_id","market_id","outcome_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "skipped_trades_observed_trade_idx" ON "skipped_trades" USING btree ("observed_trade_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "skipped_trades_watched_address_idx" ON "skipped_trades" USING btree ("watched_address_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "skipped_trades_reason_idx" ON "skipped_trades" USING btree ("reason");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "skipped_trades_created_at_idx" ON "skipped_trades" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "system_errors_component_idx" ON "system_errors" USING btree ("component");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "system_errors_severity_idx" ON "system_errors" USING btree ("severity");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "system_errors_resolved_idx" ON "system_errors" USING btree ("resolved");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "system_errors_created_at_idx" ON "system_errors" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "watched_addresses_address_idx" ON "watched_addresses" USING btree ("address");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "watched_addresses_active_idx" ON "watched_addresses" USING btree ("is_active");