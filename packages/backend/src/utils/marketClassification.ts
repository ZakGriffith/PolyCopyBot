export type MarketType = "sports" | "crypto" | "politics" | "other";

/**
 * Best-effort market type classifier.
 * Polymarket doesn't consistently expose categories in all APIs we use, so we use heuristics.
 */
export function classifyMarketType(input: {
  marketQuestion?: string | null;
  marketSlug?: string | null;
}): MarketType {
  const q = (input.marketQuestion || "").toLowerCase();
  const s = (input.marketSlug || "").toLowerCase();
  const text = `${q} ${s}`.trim();

  // Sports
  if (
    text.includes(" vs ") ||
    text.includes(" vs.") ||
    /(nba|nfl|nhl|mlb|mls|ufc|premier-league|la-liga|bundesliga|serie-a|champions-league)/i.test(
      text,
    )
  ) {
    return "sports";
  }

  // Crypto
  if (
    /(bitcoin|btc|ethereum|eth|solana|sol|xrp|doge|meme|crypto|memecoin|bsc|polygon|matic)/i.test(
      text,
    ) ||
    /(\bup\/down\b|\bupdown\b)/i.test(text)
  ) {
    return "crypto";
  }

  // Politics
  if (
    /(election|president|presidential|senate|congress|parliament|prime minister|white house|campaign|polls|democrat|republican|trump|biden|rfk|kamala)/i.test(
      text,
    )
  ) {
    return "politics";
  }

  return "other";
}

export type ExpiryBucket = "short" | "medium" | "long" | "unknown";

/**
 * Bucket by time-to-expiry at the moment the position was opened.
 * - short: < 6 hours
 * - medium: 6-24 hours
 * - long: > 24 hours
 */
export function bucketExpiryAtOpen(params: {
  openedAt: Date;
  endDate?: Date | null;
}): ExpiryBucket {
  if (!params.endDate) return "unknown";
  const ms = params.endDate.getTime() - params.openedAt.getTime();
  if (!Number.isFinite(ms) || ms <= 0) return "unknown";
  const hours = ms / (1000 * 60 * 60);
  if (hours < 6) return "short";
  if (hours < 24) return "medium";
  return "long";
}
