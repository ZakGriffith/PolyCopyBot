-- Stream trader watchlist
CREATE TABLE IF NOT EXISTS "stream_trader_watchlist" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "trader" varchar(66) NOT NULL,
  "label" varchar(255),
  "created_at" timestamp NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "stream_trader_watchlist_trader_idx" ON "stream_trader_watchlist" ("trader");
