-- Ensure skipped_trades is idempotent by observed_trade_id.
-- This migration:
-- 1) Removes any duplicate rows per observed_trade_id (keeps the earliest by created_at)
-- 2) Adds a unique index on observed_trade_id (NULLs are allowed multiple times in Postgres)

-- 1) De-duplicate existing data
WITH ranked AS (
  SELECT
    id,
    observed_trade_id,
    ROW_NUMBER() OVER (
      PARTITION BY observed_trade_id
      ORDER BY created_at ASC NULLS LAST
    ) AS rn
  FROM skipped_trades
  WHERE observed_trade_id IS NOT NULL
)
DELETE FROM skipped_trades s
USING ranked r
WHERE s.id = r.id
  AND r.rn > 1;

-- 2) Enforce uniqueness going forward
CREATE UNIQUE INDEX IF NOT EXISTS skipped_trades_observed_unique_idx
  ON skipped_trades (observed_trade_id);

