import {
  pgTable,
  uuid,
  varchar,
  text,
  timestamp,
  boolean,
  decimal,
  integer,
  jsonb,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

// ============================================================================
// WATCHED ADDRESSES
// ============================================================================
export const watchedAddresses = pgTable(
  "watched_addresses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    address: varchar("address", { length: 66 }).notNull(), // Can be username or proxy wallet
    proxyWallet: varchar("proxy_wallet", { length: 66 }), // Discovered proxy wallet (for usernames)
    label: varchar("label", { length: 255 }),
    isActive: boolean("is_active").notNull().default(true),
    executionEnabled: boolean("execution_enabled").notNull().default(true),
    percentScale: decimal("percent_scale", { precision: 5, scale: 2 }).notNull().default("100.00"),
    // Optional per-wallet override for MIRROR_WHALE_USD_PERCENT sizing mode (percent of whale notional to mirror).
    // If null, the global system setting `mirror_whale_usd_percent` is used.
    mirrorWhaleUsdPercentOverride: decimal("mirror_whale_usd_percent_override", {
      precision: 5,
      scale: 2,
    }),
    priceDeviationThreshold: decimal("price_deviation_threshold", { precision: 5, scale: 2 })
      .notNull()
      .default("7.00"),
    lastObservedTradeId: varchar("last_observed_trade_id", { length: 255 }),
    lastObservedAt: timestamp("last_observed_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    removedAt: timestamp("removed_at"),
  },
  (table) => ({
    addressIdx: index("watched_addresses_address_idx").on(table.address),
    activeIdx: index("watched_addresses_active_idx").on(table.isActive),
  })
);

// ============================================================================
// OBSERVED TRADES
// ============================================================================
export const observedTrades = pgTable(
  "observed_trades",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    watchedAddressId: uuid("watched_address_id")
      .notNull()
      .references(() => watchedAddresses.id),
    sourceTradeId: varchar("source_trade_id", { length: 255 }).notNull(),
    marketId: varchar("market_id", { length: 255 }).notNull(),
    marketSlug: varchar("market_slug", { length: 500 }),
    marketQuestion: text("market_question"),
    outcomeId: varchar("outcome_id", { length: 255 }).notNull(),
    outcomeName: varchar("outcome_name", { length: 255 }),
    side: varchar("side", { length: 10 }).notNull(), // BUY, SELL, REDEEM
    price: decimal("price", { precision: 18, scale: 8 }).notNull(),
    size: decimal("size", { precision: 18, scale: 8 }).notNull(),
    totalValue: decimal("total_value", { precision: 18, scale: 8 }).notNull(),
    executedAt: timestamp("executed_at").notNull(),
    rawData: jsonb("raw_data"),
    idempotencyKey: varchar("idempotency_key", { length: 500 }).notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    watchedAddressIdx: index("observed_trades_watched_address_idx").on(table.watchedAddressId),
    sourceTradeIdx: index("observed_trades_source_trade_idx").on(table.sourceTradeId),
    marketIdx: index("observed_trades_market_idx").on(table.marketId),
    idempotencyIdx: uniqueIndex("observed_trades_idempotency_idx").on(table.idempotencyKey),
    executedAtIdx: index("observed_trades_executed_at_idx").on(table.executedAt),
  })
);

// ============================================================================
// EXECUTION INTENTS
// ============================================================================
export const executionIntents = pgTable(
  "execution_intents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    observedTradeId: uuid("observed_trade_id")
      .references(() => observedTrades.id), // Nullable for manual liquidations
    watchedAddressId: uuid("watched_address_id")
      .notNull()
      .references(() => watchedAddresses.id),
    idempotencyKey: varchar("idempotency_key", { length: 500 }).notNull(),
    status: varchar("status", { length: 50 }).notNull().default("pending"),
    // pending, queued, executing, completed, failed, skipped, cancelled
    marketId: varchar("market_id", { length: 255 }).notNull(),
    outcomeId: varchar("outcome_id", { length: 255 }).notNull(),
    side: varchar("side", { length: 10 }).notNull(),
    sourcePrice: decimal("source_price", { precision: 18, scale: 8 }).notNull(),
    sourceSize: decimal("source_size", { precision: 18, scale: 8 }).notNull(),
    scaledSize: decimal("scaled_size", { precision: 18, scale: 8 }).notNull(),
    percentScaleApplied: decimal("percent_scale_applied", { precision: 5, scale: 2 }).notNull(),
    priceAtCreation: decimal("price_at_creation", { precision: 18, scale: 8 }),
    retryCount: integer("retry_count").notNull().default(0),
    maxRetries: integer("max_retries").notNull().default(3),
    lastError: text("last_error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    executedAt: timestamp("executed_at"),
  },
  (table) => ({
    observedTradeIdx: index("execution_intents_observed_trade_idx").on(table.observedTradeId),
    statusIdx: index("execution_intents_status_idx").on(table.status),
    idempotencyIdx: uniqueIndex("execution_intents_idempotency_idx").on(table.idempotencyKey),
    createdAtIdx: index("execution_intents_created_at_idx").on(table.createdAt),
  })
);

// ============================================================================
// EXECUTED TRADES
// ============================================================================
export const executedTrades = pgTable(
  "executed_trades",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    executionIntentId: uuid("execution_intent_id")
      .references(() => executionIntents.id), // Nullable for auto-redemptions
    watchedAddressId: uuid("watched_address_id")
      .notNull()
      .references(() => watchedAddresses.id),
    observedTradeId: uuid("observed_trade_id")
      .references(() => observedTrades.id), // Nullable for manual liquidations
    orderId: varchar("order_id", { length: 255 }),
    marketId: varchar("market_id", { length: 255 }).notNull(),
    outcomeId: varchar("outcome_id", { length: 255 }).notNull(),
    side: varchar("side", { length: 10 }).notNull(),
    requestedPrice: decimal("requested_price", { precision: 18, scale: 8 }).notNull(),
    executedPrice: decimal("executed_price", { precision: 18, scale: 8 }),
    requestedSize: decimal("requested_size", { precision: 18, scale: 8 }).notNull(),
    executedSize: decimal("executed_size", { precision: 18, scale: 8 }),
    slippage: decimal("slippage", { precision: 10, scale: 6 }),
    totalCost: decimal("total_cost", { precision: 18, scale: 8 }),
    fees: decimal("fees", { precision: 18, scale: 8 }),
    realizedPnl: decimal("realized_pnl", { precision: 18, scale: 8 }), // P/L for SELL/REDEEM trades
    status: varchar("status", { length: 50 }).notNull(), // filled, partial, failed
    executionLatencyMs: integer("execution_latency_ms"),
    rawResponse: jsonb("raw_response"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    executedAt: timestamp("executed_at"),
  },
  (table) => ({
    intentIdx: index("executed_trades_intent_idx").on(table.executionIntentId),
    // Enforce idempotency: one executed trade record per execution intent (nulls allowed for auto-redemptions/manual)
    intentUniqueIdx: uniqueIndex("executed_trades_intent_unique_idx").on(table.executionIntentId),
    watchedAddressIdx: index("executed_trades_watched_address_idx").on(table.watchedAddressId),
    marketIdx: index("executed_trades_market_idx").on(table.marketId),
    executedAtIdx: index("executed_trades_executed_at_idx").on(table.executedAt),
  })
);

// ============================================================================
// SKIPPED TRADES
// ============================================================================
export const skippedTrades = pgTable(
  "skipped_trades",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    observedTradeId: uuid("observed_trade_id")
      .references(() => observedTrades.id), // Nullable for manual liquidations
    watchedAddressId: uuid("watched_address_id")
      .notNull()
      .references(() => watchedAddresses.id),
    executionIntentId: uuid("execution_intent_id").references(() => executionIntents.id),
    reason: varchar("reason", { length: 100 }).notNull(),
    // PRICE_MOVED_UNFAVORABLY, ADDRESS_DISABLED, EXECUTION_DISABLED,
    // KILL_SWITCH_ACTIVE, RATE_LIMIT_EXCEEDED, MAX_EXPOSURE_REACHED, etc.
    details: jsonb("details"),
    sourcePrice: decimal("source_price", { precision: 18, scale: 8 }).notNull(),
    currentPrice: decimal("current_price", { precision: 18, scale: 8 }),
    priceDeviation: decimal("price_deviation", { precision: 10, scale: 6 }),
    thresholdAtTime: decimal("threshold_at_time", { precision: 5, scale: 2 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    observedTradeIdx: index("skipped_trades_observed_trade_idx").on(table.observedTradeId),
    // Enforce idempotency: one skipped trade record per observed trade (NULLs allowed for manual ops)
    observedTradeUniqueIdx: uniqueIndex("skipped_trades_observed_unique_idx").on(table.observedTradeId),
    watchedAddressIdx: index("skipped_trades_watched_address_idx").on(table.watchedAddressId),
    reasonIdx: index("skipped_trades_reason_idx").on(table.reason),
    createdAtIdx: index("skipped_trades_created_at_idx").on(table.createdAt),
  })
);

// ============================================================================
// POSITIONS
// ============================================================================
export const positions = pgTable(
  "positions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    watchedAddressId: uuid("watched_address_id")
      .notNull()
      .references(() => watchedAddresses.id),
    marketId: varchar("market_id", { length: 255 }).notNull(),
    marketSlug: varchar("market_slug", { length: 500 }),
    marketQuestion: text("market_question"),
    outcomeId: varchar("outcome_id", { length: 255 }).notNull(),
    outcomeName: varchar("outcome_name", { length: 255 }),
    size: decimal("size", { precision: 18, scale: 8 }).notNull().default("0"),
    averageEntryPrice: decimal("average_entry_price", { precision: 18, scale: 8 })
      .notNull()
      .default("0"),
    totalCost: decimal("total_cost", { precision: 18, scale: 8 }).notNull().default("0"),
    realizedPnl: decimal("realized_pnl", { precision: 18, scale: 8 }).notNull().default("0"),
    unrealizedPnl: decimal("unrealized_pnl", { precision: 18, scale: 8 }).notNull().default("0"),
    lastPrice: decimal("last_price", { precision: 18, scale: 8 }),
    isOpen: boolean("is_open").notNull().default(true),
    openedAt: timestamp("opened_at").notNull().defaultNow(),
    closedAt: timestamp("closed_at"),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (table) => ({
    watchedAddressIdx: index("positions_watched_address_idx").on(table.watchedAddressId),
    marketOutcomeIdx: index("positions_market_outcome_idx").on(table.marketId, table.outcomeId),
    isOpenIdx: index("positions_is_open_idx").on(table.isOpen),
    uniquePosition: uniqueIndex("positions_unique").on(
      table.watchedAddressId,
      table.marketId,
      table.outcomeId
    ),
  })
);

// ============================================================================
// PNL SNAPSHOTS
// ============================================================================
export const pnlSnapshots = pgTable(
  "pnl_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    watchedAddressId: uuid("watched_address_id").references(() => watchedAddresses.id),
    // null means global snapshot
    snapshotType: varchar("snapshot_type", { length: 50 }).notNull(), // hourly, daily, manual
    realizedPnl: decimal("realized_pnl", { precision: 18, scale: 8 }).notNull(),
    unrealizedPnl: decimal("unrealized_pnl", { precision: 18, scale: 8 }).notNull(),
    totalPnl: decimal("total_pnl", { precision: 18, scale: 8 }).notNull(),
    openPositionsCount: integer("open_positions_count").notNull(),
    totalTradesCount: integer("total_trades_count").notNull(),
    winningTradesCount: integer("winning_trades_count").notNull(),
    losingTradesCount: integer("losing_trades_count").notNull(),
    snapshotAt: timestamp("snapshot_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    watchedAddressIdx: index("pnl_snapshots_watched_address_idx").on(table.watchedAddressId),
    snapshotAtIdx: index("pnl_snapshots_snapshot_at_idx").on(table.snapshotAt),
    typeIdx: index("pnl_snapshots_type_idx").on(table.snapshotType),
  })
);

// ============================================================================
// SYSTEM ERRORS
// ============================================================================
export const systemErrors = pgTable(
  "system_errors",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    component: varchar("component", { length: 100 }).notNull(),
    // watcher, executor, api, etc.
    severity: varchar("severity", { length: 20 }).notNull(), // error, warning, critical
    errorCode: varchar("error_code", { length: 100 }),
    message: text("message").notNull(),
    stackTrace: text("stack_trace"),
    context: jsonb("context"),
    watchedAddressId: uuid("watched_address_id").references(() => watchedAddresses.id),
    observedTradeId: uuid("observed_trade_id").references(() => observedTrades.id),
    executionIntentId: uuid("execution_intent_id").references(() => executionIntents.id),
    resolved: boolean("resolved").notNull().default(false),
    resolvedAt: timestamp("resolved_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => ({
    componentIdx: index("system_errors_component_idx").on(table.component),
    severityIdx: index("system_errors_severity_idx").on(table.severity),
    resolvedIdx: index("system_errors_resolved_idx").on(table.resolved),
    createdAtIdx: index("system_errors_created_at_idx").on(table.createdAt),
  })
);

// ============================================================================
// SYSTEM STATE (for kill switch, global settings)
// ============================================================================
export const systemState = pgTable("system_state", {
  id: uuid("id").defaultRandom().primaryKey(),
  key: varchar("key", { length: 100 }).notNull().unique(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  updatedBy: varchar("updated_by", { length: 255 }),
});

// ============================================================================
// MARKET CACHE
// ============================================================================
export const marketCache = pgTable(
  "market_cache",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    marketId: varchar("market_id", { length: 255 }).notNull().unique(),
    slug: varchar("slug", { length: 500 }),
    question: text("question"),
    outcomes: jsonb("outcomes"),
    endDate: timestamp("end_date"),
    active: boolean("active").notNull().default(true),
    rawData: jsonb("raw_data"),
    fetchedAt: timestamp("fetched_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
  },
  (table) => ({
    marketIdIdx: index("market_cache_market_id_idx").on(table.marketId),
    expiresAtIdx: index("market_cache_expires_at_idx").on(table.expiresAt),
  })
);

// ============================================================================
// RELATIONS
// ============================================================================
export const watchedAddressesRelations = relations(watchedAddresses, ({ many }) => ({
  observedTrades: many(observedTrades),
  executionIntents: many(executionIntents),
  executedTrades: many(executedTrades),
  skippedTrades: many(skippedTrades),
  positions: many(positions),
  pnlSnapshots: many(pnlSnapshots),
}));

export const observedTradesRelations = relations(observedTrades, ({ one, many }) => ({
  watchedAddress: one(watchedAddresses, {
    fields: [observedTrades.watchedAddressId],
    references: [watchedAddresses.id],
  }),
  executionIntents: many(executionIntents),
  executedTrades: many(executedTrades),
  skippedTrades: many(skippedTrades),
}));

export const executionIntentsRelations = relations(executionIntents, ({ one, many }) => ({
  observedTrade: one(observedTrades, {
    fields: [executionIntents.observedTradeId],
    references: [observedTrades.id],
  }),
  watchedAddress: one(watchedAddresses, {
    fields: [executionIntents.watchedAddressId],
    references: [watchedAddresses.id],
  }),
  executedTrades: many(executedTrades),
}));

export const executedTradesRelations = relations(executedTrades, ({ one }) => ({
  executionIntent: one(executionIntents, {
    fields: [executedTrades.executionIntentId],
    references: [executionIntents.id],
  }),
  watchedAddress: one(watchedAddresses, {
    fields: [executedTrades.watchedAddressId],
    references: [watchedAddresses.id],
  }),
  observedTrade: one(observedTrades, {
    fields: [executedTrades.observedTradeId],
    references: [observedTrades.id],
  }),
}));

export const skippedTradesRelations = relations(skippedTrades, ({ one }) => ({
  observedTrade: one(observedTrades, {
    fields: [skippedTrades.observedTradeId],
    references: [observedTrades.id],
  }),
  watchedAddress: one(watchedAddresses, {
    fields: [skippedTrades.watchedAddressId],
    references: [watchedAddresses.id],
  }),
  executionIntent: one(executionIntents, {
    fields: [skippedTrades.executionIntentId],
    references: [executionIntents.id],
  }),
}));

export const positionsRelations = relations(positions, ({ one }) => ({
  watchedAddress: one(watchedAddresses, {
    fields: [positions.watchedAddressId],
    references: [watchedAddresses.id],
  }),
}));

