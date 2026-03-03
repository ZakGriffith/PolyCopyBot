import { z } from "zod";
import Decimal from "decimal.js";

// Configure Decimal.js for safe financial calculations
Decimal.set({
  precision: 20,
  rounding: Decimal.ROUND_DOWN, // Always round down for safety
  toExpNeg: -18,
  toExpPos: 18,
});

// ============================================================================
// ENUMS
// ============================================================================
export const TradeSide = z.enum(["BUY", "SELL", "REDEEM"]);
export type TradeSide = z.infer<typeof TradeSide>;

export const ExecutionStatus = z.enum([
  "pending",
  "queued",
  "executing",
  "completed",
  "failed",
  "skipped",
  "cancelled",
]);
export type ExecutionStatus = z.infer<typeof ExecutionStatus>;

export const SkipReason = z.enum([
  "PRICE_MOVED_UNFAVORABLY",
  "ADDRESS_DISABLED",
  "EXECUTION_DISABLED",
  "KILL_SWITCH_ACTIVE",
  // Watcher-side policy filters (trades observed but never enqueued)
  "EXISTING_POSITION_AT_START",
  "BUY_DISABLED",
  "POLICY_FILTERED",
  "NO_POSITION_TO_SELL",
  "RATE_LIMIT_EXCEEDED",
  "MAX_EXPOSURE_REACHED",
  "MAX_POSITIONS_REACHED",
  "DUPLICATE_TRADE",
  "MARKET_CLOSED",
  "INSUFFICIENT_BALANCE",
  "API_ERROR",
  "VALIDATION_ERROR",
  "MARKET_BLOCKED",
  "TRADE_TOO_OLD",
  // Watcher detected trade too late (age exceeded threshold at observation time)
  "OBSERVED_TOO_LATE",
  // Scaled trade value below minimum ($1 default)
  "BELOW_MIN_TRADE_VALUE",
  // Balance too low to enter a new market (no existing position)
  "BELOW_MIN_BALANCE_NEW_MARKET",
]);
export type SkipReason = z.infer<typeof SkipReason>;

export const TradeStatus = z.enum(["filled", "partial", "failed", "pending"]);
export type TradeStatus = z.infer<typeof TradeStatus>;

// Trade execution mode determines how orders are placed:
// - LIMIT (GTC): Good Till Cancelled - limit order at current price, stays on book until filled
// - MARKET_FOK: Fill or Kill - must fill 100% immediately or cancel entirely
// - MARKET_FAK: Fill and Kill (IOC) - fill what's available immediately, cancel the rest
export const TradeExecutionMode = z.enum(["LIMIT", "MARKET_FOK", "MARKET_FAK"]);
export type TradeExecutionMode = z.infer<typeof TradeExecutionMode>;

// Legacy alias for backwards compatibility (MARKET = MARKET_FOK)
export const LEGACY_MARKET_MODE = "MARKET_FOK" as const;

// ============================================================================
// POLYMARKET API SCHEMAS
// ============================================================================
export const PolymarketTradeSchema = z.object({
  id: z.string(),
  taker: z.string(),
  maker: z.string().optional(),
  market: z.string(),
  asset_id: z.string(),
  side: z.enum(["BUY", "SELL"]),
  price: z.string(),
  size: z.string(),
  fee_rate_bps: z.string().optional(),
  timestamp: z.string(),
  transaction_hash: z.string().optional(),
});
export type PolymarketTrade = z.infer<typeof PolymarketTradeSchema>;

export const PolymarketMarketSchema = z.object({
  condition_id: z.string(),
  question_id: z.string().optional(),
  tokens: z.array(
    z.object({
      token_id: z.string(),
      outcome: z.string(),
      price: z.string().optional(),
    }),
  ),
  minimum_order_size: z.string().optional(),
  minimum_tick_size: z.string().optional(),
  active: z.boolean().optional(),
  closed: z.boolean().optional(),
  end_date_iso: z.string().optional(),
});
export type PolymarketMarket = z.infer<typeof PolymarketMarketSchema>;

export const PolymarketPriceSchema = z.object({
  token_id: z.string(),
  price: z.string(),
});
export type PolymarketPrice = z.infer<typeof PolymarketPriceSchema>;

export const GammaMarketSchema = z.object({
  id: z.string(),
  question: z.string(),
  slug: z.string().optional(),
  conditionId: z.string(),
  outcomes: z.string().optional(), // JSON string like "[\"Yes\", \"No\"]"
  outcomePrices: z.string().optional(), // JSON string like "[\"0\", \"1\"]"
  clobTokenIds: z.string().optional(), // JSON string of token IDs
  endDate: z.string().optional(),
  active: z.boolean().optional(),
  closed: z.boolean().optional(),
  umaResolutionStatus: z.string().optional(),
  automaticallyResolved: z.boolean().optional(),
});
export type GammaMarket = z.infer<typeof GammaMarketSchema>;

// ============================================================================
// INTERNAL SCHEMAS
// ============================================================================
export const NormalizedTradeSchema = z.object({
  sourceTradeId: z.string(),
  sourceAddress: z.string(),
  marketId: z.string(),
  outcomeId: z.string(),
  side: TradeSide,
  price: z.string(),
  size: z.string(),
  totalValue: z.string(),
  executedAt: z.date(),
  rawData: z.unknown().optional(),
});
export type NormalizedTrade = z.infer<typeof NormalizedTradeSchema>;

export const WatchedAddressInputSchema = z.object({
  // Can be either:
  // - Ethereum address (0x...)
  // - Polymarket username (alphanumeric, 2-50 chars)
  address: z
    .string()
    .min(2)
    .max(66)
    .refine((val) => {
      // If starts with 0x, must be valid hex
      if (val.startsWith("0x")) {
        return /^0x[a-fA-F0-9]+$/.test(val) && val.length >= 10;
      }
      // Otherwise, allow alphanumeric usernames (with some special chars)
      return /^[a-zA-Z0-9_.-]+$/.test(val);
    }, "Must be a valid Ethereum address (0x...) or Polymarket username"),
  label: z.string().max(255).optional(),
  executionEnabled: z.boolean().optional().default(true),
  percentScale: z.coerce.number().min(1).max(100).optional().default(100),
  // Optional per-wallet override for MIRROR_WHALE_USD_PERCENT sizing mode.
  // If null/undefined, the global `mirrorWhaleUsdPercent` setting is used.
  mirrorWhaleUsdPercentOverride: z
    .union([z.coerce.number().min(0).max(200), z.null()])
    .optional(),
  priceDeviationThreshold: z.coerce
    .number()
    .min(0)
    .max(100)
    .optional()
    .default(2),
});
export type WatchedAddressInput = z.infer<typeof WatchedAddressInputSchema>;

export const UpdateWatchedAddressSchema = z.object({
  label: z.string().max(255).optional(),
  executionEnabled: z.boolean().optional(),
  percentScale: z.coerce.number().min(1).max(100).optional(),
  mirrorWhaleUsdPercentOverride: z
    .union([z.coerce.number().min(0).max(200), z.null()])
    .optional(),
  priceDeviationThreshold: z.coerce.number().min(0).max(100).optional(),
});
export type UpdateWatchedAddress = z.infer<typeof UpdateWatchedAddressSchema>;

export const SystemSettingsSchema = z.object({
  killSwitchActive: z.boolean(),
  globalExecutionEnabled: z.boolean(),
  dryRunMode: z.boolean(),
  maxTradesPerMinute: z.number().min(1).max(100),
  maxExposurePerMarket: z.number().min(0),
  maxOpenPositions: z.number().min(1).max(1000),
  // Position sizing settings
  tradePercent: z.number().min(0.1).max(100),
  // Allow >100 for dry-run stress tests (enforced by route for live mode)
  maxMarketPercent: z.number().min(0).max(1000),
  accountBalance: z.number().min(1),
  // P/L offset for Trading Base calculation (set when user "resets" Trading Base P/L)
  tradingBasePnlOffset: z.number(),
  // Price deviation threshold (%) - applies to all addresses when changed
  defaultPriceDeviationThreshold: z.number().min(0).max(50),
  // ==========================================================================
  // POLICY KNOBS (runtime-adjustable)
  // ==========================================================================
  buyEnabled: z.boolean(),
  buyTargetSpendUsd: z.number().min(0).max(1000),
  buyMaxAgeSeconds: z.number().min(5).max(600),
  buyMinExpiryMinutes: z
    .number()
    .min(0)
    .max(60 * 24 * 30), // up to 30 days
  allowMarketSports: z.boolean(),
  allowMarketCrypto: z.boolean(),
  allowMarketPolitics: z.boolean(),
  allowMarketOther: z.boolean(),
  // SELL behavior knobs
  minSellShares: z.number().min(0).max(1e9),
  takeProfitEnabled: z.boolean(),
  takeProfitThresholdPct: z.number().min(0).max(1000),
  takeProfitMinSellPercent: z.number().min(0).max(100),
  // Sizing modes (for testing)
  buySizingMode: z.enum([
    "TARGET_SPEND",
    "MIRROR_WHALE_SIZE",
    "MIRROR_WHALE_USD_PERCENT",
  ]),
  sellSizingMode: z.enum([
    "PROPORTIONAL",
    "MIRROR_WHALE_SIZE",
    "MIRROR_WHALE_USD_PERCENT",
  ]),
  // Percent of whale USD notional to mirror when using MIRROR_WHALE_USD_PERCENT
  mirrorWhaleUsdPercent: z.number().min(0).max(200),
  // Testing / override knobs
  ignoreExposureCaps: z.boolean(),
  // Trade execution mode: LIMIT (fetch price first, place at that price) or MARKET (true market order)
  tradeExecutionMode: TradeExecutionMode,
  // Initial wallet balance for calculating TRUE P/L (portfolio change from start)
  initialWalletBalance: z.number().min(0).optional(),
  // Minimum balance to enter a new market (skip BUY if below this and no existing position)
  minBalanceNewMarket: z.number().min(0),
  // When true, adjust BUY trades below Polymarket minimum up to $1.15 instead of skipping
  adjustBelowMinimum: z.boolean(),
});
export type SystemSettings = z.infer<typeof SystemSettingsSchema>;

// ============================================================================
// API RESPONSE SCHEMAS
// ============================================================================
export const PaginationSchema = z.object({
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(100).default(20),
});
export type Pagination = z.infer<typeof PaginationSchema>;

export const TradeFilterSchema = z.object({
  watchedAddressId: z.string().uuid().optional(),
  marketId: z.string().optional(),
  side: TradeSide.optional(),
  startDate: z.coerce.date().optional(),
  endDate: z.coerce.date().optional(),
  // When false, only return trades from watched addresses that are not paused (executionEnabled = true)
  includePaused: z
    .union([z.literal("true"), z.literal("false"), z.boolean()])
    .optional()
    .transform((v) => (v === undefined ? true : v === true || v === "true")),
  // When true, only return trades observed via the realtime stream.
  streamOnly: z
    .union([z.literal("true"), z.literal("false"), z.boolean()])
    .optional()
    .transform((v) => v === true || v === "true"),
});
export type TradeFilter = z.infer<typeof TradeFilterSchema>;

// ============================================================================
// DECIMAL HELPERS
// ============================================================================
export function toDecimal(value: string | number | Decimal): Decimal {
  return new Decimal(value);
}

export function calculatePercentScaledSize(
  sourceSize: string,
  percentScale: number,
): string {
  const size = new Decimal(sourceSize);
  const scale = new Decimal(percentScale).dividedBy(100);
  return size.times(scale).toFixed(8);
}

/**
 * Balance-based position sizing for copy trading
 *
 * Rules:
 * - Trade size = tradePercent% of available balance
 * - Minimum $1 (Polymarket floor)
 * - Check against market exposure cap separately
 *
 * @param availableBalance - Current available balance in USD
 * @param tradePercent - Percentage of balance to risk per trade (e.g., 2)
 * @param sourcePrice - Price per share
 * @returns Trade size in shares and cost in USD
 */
export function calculateBalanceBasedSize(
  availableBalance: string | number,
  tradePercent: number,
  sourcePrice: string,
): { copySize: string; copyCostUsd: string } {
  const balance = new Decimal(availableBalance);
  const price = new Decimal(sourcePrice);
  const percent = new Decimal(tradePercent).dividedBy(100);

  const MIN_TRADE = new Decimal(1); // Polymarket minimum ~$1

  // Calculate trade cost as percentage of balance
  let copyCost = balance.times(percent);

  // Enforce minimum
  if (copyCost.lessThan(MIN_TRADE)) {
    copyCost = MIN_TRADE;
  }

  // Calculate size from cost and price
  if (price.isZero()) {
    return { copySize: "0", copyCostUsd: "0" };
  }

  const copySize = copyCost.dividedBy(price);

  return {
    copySize: copySize.toFixed(8),
    copyCostUsd: copyCost.toFixed(2),
  };
}

/**
 * Check if adding a trade would exceed market exposure limit
 *
 * @param currentMarketExposure - Current total cost in this market
 * @param proposedTradeCost - Cost of the new trade
 * @param availableBalance - Current available balance
 * @param maxMarketPercent - Max % of balance allowed per market (e.g., 5)
 * @returns Object with allowed status and max additional exposure
 */
export function checkMarketExposure(
  currentMarketExposure: string | number,
  proposedTradeCost: string | number,
  availableBalance: string | number,
  maxMarketPercent: number,
): { allowed: boolean; maxAdditional: string; reason?: string } {
  const current = new Decimal(currentMarketExposure);
  const proposed = new Decimal(proposedTradeCost);
  const balance = new Decimal(availableBalance);
  const maxPercent = new Decimal(maxMarketPercent).dividedBy(100);

  const maxExposure = balance.times(maxPercent);
  const afterTrade = current.plus(proposed);

  if (afterTrade.greaterThan(maxExposure)) {
    const remaining = maxExposure.minus(current);
    if (remaining.lessThanOrEqualTo(0)) {
      return {
        allowed: false,
        maxAdditional: "0",
        reason: `MAX_MARKET_EXPOSURE: Already at ${current.toFixed(2)} / ${maxExposure.toFixed(2)} (${maxMarketPercent}%)`,
      };
    }
    return {
      allowed: true,
      maxAdditional: remaining.toFixed(2),
      reason: `Reduced to ${remaining.toFixed(2)} to stay within ${maxMarketPercent}% market limit`,
    };
  }

  return {
    allowed: true,
    maxAdditional: proposed.toFixed(2),
  };
}

/**
 * Smart BUY scaling for copy trading with limited capital
 *
 * Rules:
 * - Source buy ≤ $3: Copy exact amount
 * - Source buy > $3: Logarithmic scale, max $5
 *
 * The logarithmic formula ensures:
 * - $3 → $3.00 (exact)
 * - $10 → ~$3.50
 * - $30 → ~$4.00
 * - $100 → ~$4.50
 * - $1,000+ → $5.00 (max)
 *
 * @deprecated Use calculateBalanceBasedSize for percentage-based sizing
 */
export function calculateSmartBuySize(
  sourceCostUsd: string,
  sourcePrice: string,
): { copySize: string; copyCostUsd: string } {
  const cost = new Decimal(sourceCostUsd);
  const price = new Decimal(sourcePrice);

  const MIN_THRESHOLD = new Decimal(3);
  const MAX_COPY = new Decimal(5);

  let copyCost: Decimal;

  if (cost.lessThanOrEqualTo(MIN_THRESHOLD)) {
    // Small trades: copy exact amount
    copyCost = cost;
  } else {
    // Larger trades: logarithmic scaling
    // Formula: $3 + $2 * log10(sourceCost / 3), capped at $5
    // This gives a smooth curve from $3 at the threshold to $5 at ~$300+
    const logFactor = Decimal.log10(cost.dividedBy(MIN_THRESHOLD));
    copyCost = MIN_THRESHOLD.plus(new Decimal(2).times(logFactor));

    // Cap at max
    if (copyCost.greaterThan(MAX_COPY)) {
      copyCost = MAX_COPY;
    }
  }

  // Calculate how many shares this buys at the source price
  // copySize = copyCost / price
  const copySize = price.greaterThan(0)
    ? copyCost.dividedBy(price).toFixed(8)
    : "0";

  return {
    copySize,
    copyCostUsd: copyCost.toFixed(2),
  };
}

export function calculatePriceDeviation(
  sourcePrice: string,
  currentPrice: string,
  side: TradeSide = "BUY",
): {
  deviation: string;
  isUnfavorable: boolean;
  direction: "up" | "down" | "none";
} {
  const source = new Decimal(sourcePrice);
  const current = new Decimal(currentPrice);

  if (source.isZero()) {
    return { deviation: "0", isUnfavorable: false, direction: "none" };
  }

  // Calculate raw deviation (positive = price went up, negative = price went down)
  const rawDeviation = current.minus(source).dividedBy(source).times(100);
  const direction: "up" | "down" | "none" = rawDeviation.greaterThan(0)
    ? "up"
    : rawDeviation.lessThan(0)
      ? "down"
      : "none";

  // Determine if unfavorable based on trade side:
  // - BUY: unfavorable if price went UP (we pay more)
  // - SELL: unfavorable if price went DOWN (we receive less)
  const isUnfavorable =
    side === "BUY"
      ? rawDeviation.greaterThan(0) // Price up = bad for buyer
      : rawDeviation.lessThan(0); // Price down = bad for seller

  return {
    deviation: rawDeviation.abs().toFixed(6),
    isUnfavorable,
    direction,
  };
}

export function generateIdempotencyKey(params: {
  sourceAddress: string;
  marketId: string;
  outcomeId: string;
  side: TradeSide;
  sourceTradeId: string;
}): string {
  const normalized = [
    params.sourceAddress.toLowerCase(),
    params.marketId,
    params.outcomeId,
    params.side,
    params.sourceTradeId,
  ].join(":");

  return normalized;
}

// ============================================================================
// QUEUE JOB TYPES
// ============================================================================
export interface ExecuteTradeJob {
  executionIntentId: string;
  observedTradeId: string | null;
  watchedAddressId: string;
  marketId: string;
  outcomeId: string;
  side: TradeSide;
  scaledSize: string;
  sourcePrice: string;
  // Optional execution price override (set by executor validation logic).
  executionPrice?: string;
  // Market metadata from observed trade (fallback for position creation)
  marketSlug?: string;
  marketQuestion?: string;
  outcomeName?: string;
  // Manual/emergency execution paths (e.g. Liquidate All) may bypass global kill switch.
  bypassKillSwitch?: boolean;
}

export interface WatchAddressJob {
  watchedAddressId: string;
  address: string;
}
