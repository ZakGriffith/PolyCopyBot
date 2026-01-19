-- Add stream ingest timestamp for observed trades (null for poll-based).
ALTER TABLE "observed_trades"
ADD COLUMN IF NOT EXISTS "stream_received_at" timestamp;

