-- Raw market stream trades (only when trader address is present)
CREATE TABLE IF NOT EXISTS "stream_trades" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "stream_trade_id" varchar(255) NOT NULL,
  "trader" varchar(66) NOT NULL,
  "maker" varchar(66),
  "taker" varchar(66),
  "market_id" varchar(255) NOT NULL,
  "asset_id" varchar(255) NOT NULL,
  "side" varchar(10) NOT NULL,
  "price" decimal(18, 8) NOT NULL,
  "size" decimal(18, 8) NOT NULL,
  "executed_at" timestamp NOT NULL,
  "received_at" timestamp NOT NULL,
  "raw_data" jsonb,
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "stream_trades_stream_trade_id_idx" ON "stream_trades" ("stream_trade_id");
CREATE INDEX IF NOT EXISTS "stream_trades_trader_idx" ON "stream_trades" ("trader");
CREATE INDEX IF NOT EXISTS "stream_trades_asset_idx" ON "stream_trades" ("asset_id");
CREATE INDEX IF NOT EXISTS "stream_trades_executed_at_idx" ON "stream_trades" ("executed_at");
