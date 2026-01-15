-- Schema consistency fixes to align runtime assumptions with Postgres.
--
-- 1) Manual liquidations create intents with observed_trade_id = NULL, which later produces executed_trades with observed_trade_id = NULL.
--    So executed_trades.observed_trade_id must be nullable.
-- 2) Keep watched_addresses.price_deviation_threshold default aligned with config default (7%).

-- Make executed_trades.observed_trade_id nullable (idempotent)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relname = 'executed_trades'
      AND a.attname = 'observed_trade_id'
      AND a.attnotnull = true
  ) THEN
    ALTER TABLE executed_trades ALTER COLUMN observed_trade_id DROP NOT NULL;
  END IF;
END $$;

-- Align watched_addresses.price_deviation_threshold default
ALTER TABLE watched_addresses
  ALTER COLUMN price_deviation_threshold SET DEFAULT '7.00';

