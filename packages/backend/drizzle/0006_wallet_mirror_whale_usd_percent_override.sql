-- Add per-wallet override for MIRROR_WHALE_USD_PERCENT sizing mode.
-- When set, this percentage takes precedence over the global system setting `mirror_whale_usd_percent`
-- for that watched address only.

ALTER TABLE "watched_addresses"
ADD COLUMN IF NOT EXISTS "mirror_whale_usd_percent_override" numeric(5, 2);

