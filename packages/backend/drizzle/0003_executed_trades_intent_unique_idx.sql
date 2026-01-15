-- Ensure executed_trades is idempotent by execution_intent_id.
-- This migration:
-- 1) Removes any duplicate rows per execution_intent_id (keeps the earliest by created_at)
-- 2) Adds a unique index on execution_intent_id (NULLs are allowed multiple times in Postgres)

-- 1) De-duplicate existing data (dry-run DBs can accumulate duplicates due to retries)
WITH ranked AS (
  SELECT
    id,
    execution_intent_id,
    ROW_NUMBER() OVER (
      PARTITION BY execution_intent_id
      ORDER BY created_at ASC NULLS LAST
    ) AS rn
  FROM executed_trades
  WHERE execution_intent_id IS NOT NULL
)
DELETE FROM executed_trades e
USING ranked r
WHERE e.id = r.id
  AND r.rn > 1;

-- 2) Enforce uniqueness going forward
CREATE UNIQUE INDEX IF NOT EXISTS executed_trades_intent_unique_idx
  ON executed_trades (execution_intent_id);

