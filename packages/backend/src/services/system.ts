import { db } from "../db/index.js";
import {
  systemState,
  watchedAddresses,
  positions,
  executionIntents,
  executedTrades,
  skippedTrades,
  pnlSnapshots,
} from "../db/schema.js";
import { eq, and, sql, desc, isNull } from "drizzle-orm";
import { config } from "../config/index.js";
import {
  SystemSettings,
  WatchedAddressInput,
  UpdateWatchedAddress,
} from "../types/index.js";
import Decimal from "decimal.js";
import { JsonRpcProvider } from "@ethersproject/providers";
import { Contract } from "@ethersproject/contracts";

// USDC.e (Bridged USDC) contract on Polygon - THIS IS WHAT POLYMARKET USES
// NOT to be confused with native USDC (0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359)
const USDC_E_ADDRESS = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
const ERC20_ABI = [
  "function balanceOf(address account) view returns (uint256)",
];

// Fallback RPC endpoints for Polygon (tried in order)
const POLYGON_RPC_ENDPOINTS = [
  "https://polygon-mainnet.g.alchemy.com/v2/f4wervNh19xDfQtPGuiba", // Alchemy (most reliable)
  "https://polygon-bor-rpc.publicnode.com", // PublicNode
  "https://polygon.llamarpc.com", // LlamaRPC
  "https://polygon-rpc.com", // Default public RPC (often flaky)
];

/**
 * System Service
 *
 * Manages system-wide settings, watched addresses, and P/L calculations.
 */
export class SystemService {
  private cachedUsdcBalance: number | null = null;
  private lastBalanceFetch: number = 0;
  private readonly BALANCE_CACHE_TTL_MS = 30000; // 30 seconds

  /**
   * Get actual USDC balance from the blockchain
   * Tries multiple RPC endpoints with fallback
   */
  async getOnChainUsdcBalance(): Promise<number> {
    // Return cached value if still fresh
    const now = Date.now();
    if (
      this.cachedUsdcBalance !== null &&
      now - this.lastBalanceFetch < this.BALANCE_CACHE_TTL_MS
    ) {
      return this.cachedUsdcBalance;
    }

    const balanceAddress = (
      config.wallet.proxyAddress || config.wallet.address
    )?.toLowerCase();

    if (!balanceAddress) {
      console.warn(
        "[System] No wallet address configured, using fallback balance",
      );
      return config.positionSizing.accountBalance;
    }

    // Build list of RPCs to try: configured first, then fallbacks
    const rpcsToTry = config.polygon?.rpcUrl 
      ? [config.polygon.rpcUrl, ...POLYGON_RPC_ENDPOINTS.filter(r => r !== config.polygon?.rpcUrl)]
      : POLYGON_RPC_ENDPOINTS;

    // Try each RPC endpoint until one succeeds
    for (const rpcUrl of rpcsToTry) {
      try {
        const provider = new JsonRpcProvider(rpcUrl);
        const usdc = new Contract(USDC_E_ADDRESS, ERC20_ABI, provider);
        const balance = await usdc.balanceOf(balanceAddress);

        this.cachedUsdcBalance = parseFloat(balance.toString()) / 1e6;
        this.lastBalanceFetch = now;

        // Log which RPC succeeded (only if not the primary)
        if (rpcUrl !== config.polygon?.rpcUrl) {
          console.log(`[System] USDC balance fetched via fallback RPC: ${rpcUrl.substring(0, 40)}...`);
        }

        return this.cachedUsdcBalance;
      } catch (error) {
        // Log failure and try next RPC
        const shortUrl = rpcUrl.substring(0, 40);
        console.warn(`[System] RPC failed (${shortUrl}...), trying next...`);
      }
    }

    // All RPCs failed
    console.error("[System] All RPC endpoints failed for USDC balance fetch");
    // Return cached value if available, otherwise fallback to config
    return this.cachedUsdcBalance ?? config.positionSizing.accountBalance;
  }

  /**
   * Initialize system state with defaults
   */
  async initialize(): Promise<void> {
    const defaults: Record<string, unknown> = {
      kill_switch_active: false,
      global_execution_enabled: true,
      dry_run_mode: config.safety.dryRun,
      max_trades_per_minute: config.safety.maxTradesPerMinute,
      max_exposure_per_market: config.safety.maxExposurePerMarket,
      max_open_positions: config.safety.maxOpenPositions,
      // Policy knobs (runtime-adjustable)
      buy_enabled: true,
      buy_target_spend_usd: 2,
      buy_max_age_seconds: 60,
      buy_min_expiry_minutes: 0,
      allow_market_sports: true,
      allow_market_crypto: true,
      allow_market_politics: true,
      allow_market_other: true,
      min_sell_shares: 0,
      take_profit_enabled: false,
      take_profit_threshold_pct: 20,
      take_profit_min_sell_percent: 50,
      buy_sizing_mode: "MIRROR_WHALE_SIZE",
      sell_sizing_mode: "MIRROR_WHALE_SIZE",
      mirror_whale_usd_percent: 10,
      ignore_exposure_caps: false,
      min_balance_new_market: 100,
      adjust_below_minimum: false,
    };

    for (const [key, value] of Object.entries(defaults)) {
      const existing = await db
        .select()
        .from(systemState)
        .where(eq(systemState.key, key))
        .limit(1);

      if (!existing[0]) {
        await db.insert(systemState).values({
          key,
          value: value as any,
        });
      }
    }

    console.log("[System] Initialized system state");
  }

  // ==========================================================================
  // KILL SWITCH
  // ==========================================================================

  /**
   * Activate the global kill switch
   * This immediately halts all new trade execution
   */
  async activateKillSwitch(updatedBy?: string): Promise<void> {
    await db
      .update(systemState)
      .set({
        value: true,
        updatedAt: new Date(),
        updatedBy,
      })
      .where(eq(systemState.key, "kill_switch_active"));

    // Cancel all pending/queued/executing BUY intents.
    // SELL/REDEEM are allowed to proceed while halted so we can exit/redeem safely.
    await db
      .update(executionIntents)
      .set({
        status: "cancelled",
        lastError: "KILL_SWITCH_ACTIVATED",
        updatedAt: new Date(),
      })
      .where(
        sql`${executionIntents.status} IN ('pending', 'queued', 'executing') AND ${executionIntents.side} = 'BUY'`,
      );

    console.log("[System] Kill switch ACTIVATED");
  }

  /**
   * Deactivate the global kill switch
   */
  async deactivateKillSwitch(updatedBy?: string): Promise<void> {
    await db
      .update(systemState)
      .set({
        value: false,
        updatedAt: new Date(),
        updatedBy,
      })
      .where(eq(systemState.key, "kill_switch_active"));

    console.log("[System] Kill switch DEACTIVATED");
  }

  /**
   * Get kill switch status
   */

  // ==========================================================================
  // SIMULATED WALLET BALANCE (Dry Run)
  // ==========================================================================

  /**
   * Get the simulated wallet balance for dry run mode.
   * This tracks a realistic wallet that changes with each trade.
   */
  async getSimulatedWalletBalance(): Promise<number> {
    const result = await db
      .select()
      .from(systemState)
      .where(eq(systemState.key, "simulated_wallet_balance"))
      .limit(1);

    if (result[0]?.value !== undefined && result[0]?.value !== null) {
      return Number(result[0].value);
    }

    // If not set, initialize from config
    const startBalance = config.positionSizing.dryRunStartBalance ?? 
                         config.positionSizing.accountBalance;
    await this.setSimulatedWalletBalance(startBalance, "init");
    return startBalance;
  }

  /**
   * Set the simulated wallet balance
   */
  async setSimulatedWalletBalance(balance: number, updatedBy?: string): Promise<void> {
    const existing = await db
      .select()
      .from(systemState)
      .where(eq(systemState.key, "simulated_wallet_balance"))
      .limit(1);

    if (existing.length > 0) {
      await db
        .update(systemState)
        .set({
          value: balance,
          updatedAt: new Date(),
          updatedBy,
        })
        .where(eq(systemState.key, "simulated_wallet_balance"));
    } else {
      await db.insert(systemState).values({
        key: "simulated_wallet_balance",
        value: balance,
        updatedBy,
      });
    }
  }

  /**
   * Adjust the simulated wallet balance (add or subtract)
   * Returns the new balance
   */
  async adjustSimulatedWalletBalance(amount: number, reason?: string): Promise<number> {
    const current = await this.getSimulatedWalletBalance();
    const newBalance = Math.max(0, current + amount); // Don't go negative
    await this.setSimulatedWalletBalance(newBalance, reason);
    console.log(`[System] Simulated wallet: $${current.toFixed(2)} ${amount >= 0 ? '+' : ''}${amount.toFixed(2)} = $${newBalance.toFixed(2)} (${reason})`);
    return newBalance;
  }
  async isKillSwitchActive(): Promise<boolean> {
    const result = await db
      .select()
      .from(systemState)
      .where(eq(systemState.key, "kill_switch_active"))
      .limit(1);

    return result[0]?.value === true;
  }

  // ==========================================================================
  // SYSTEM SETTINGS
  // ==========================================================================

  /**
   * Get all system settings
   * Note: accountBalance is fetched from the blockchain in real-time
   */
  async getSettings(): Promise<SystemSettings> {
    const results = await db.select().from(systemState);

    const settings: Record<string, unknown> = {};
    for (const row of results) {
      settings[row.key] = row.value;
    }

    // Account balance depends on mode:
    // - Dry-run: use configured simulated balance (stable, deterministic)
    // - Live: use actual USDC.e balance from chain (cached)
    const isDryRun = settings.dry_run_mode === true;
    const dryRunStartBalance =
      config.positionSizing.dryRunStartBalance ??
      config.positionSizing.accountBalance;
    const accountBalance = isDryRun
      ? dryRunStartBalance
      : await this.getOnChainUsdcBalance();

    return {
      killSwitchActive: settings.kill_switch_active === true,
      globalExecutionEnabled: settings.global_execution_enabled !== false,
      dryRunMode: isDryRun,
      maxTradesPerMinute:
        Number(settings.max_trades_per_minute) ||
        config.safety.maxTradesPerMinute,
      maxExposurePerMarket: (() => {
        const v = Number(settings.max_exposure_per_market);
        return Number.isFinite(v) ? v : config.safety.maxExposurePerMarket;
      })(),
      maxOpenPositions:
        Number(settings.max_open_positions) || config.safety.maxOpenPositions,
      // Position sizing settings
      tradePercent:
        Number(settings.trade_percent) || config.positionSizing.tradePercent,
      maxMarketPercent: (() => {
        const v = Number(settings.max_market_percent);
        return Number.isFinite(v) ? v : config.positionSizing.maxMarketPercent;
      })(),
      // Account balance is now fetched from the blockchain!
      accountBalance,
      // P/L offset for Trading Base (defaults to 0)
      tradingBasePnlOffset: Number(settings.trading_base_pnl_offset) || 0,
      // Price deviation threshold - applies to all addresses
      defaultPriceDeviationThreshold:
        Number(settings.default_price_deviation_threshold) ||
        config.safety.defaultPriceDeviationThreshold,
      // Policy knobs
      buyEnabled: settings.buy_enabled !== false,
      buyTargetSpendUsd: Number(settings.buy_target_spend_usd) || 2,
      buyMaxAgeSeconds: Number(settings.buy_max_age_seconds) || 60,
      buyMinExpiryMinutes: Number(settings.buy_min_expiry_minutes) || 0,
      allowMarketSports: settings.allow_market_sports !== false,
      allowMarketCrypto: settings.allow_market_crypto !== false,
      allowMarketPolitics: settings.allow_market_politics !== false,
      allowMarketOther: settings.allow_market_other !== false,
      minSellShares: Number(settings.min_sell_shares) || 0,
      takeProfitEnabled: settings.take_profit_enabled === true,
      takeProfitThresholdPct: Number(settings.take_profit_threshold_pct) || 20,
      takeProfitMinSellPercent:
        Number(settings.take_profit_min_sell_percent) || 50,
      buySizingMode: (settings.buy_sizing_mode as any) || "MIRROR_WHALE_SIZE",
      sellSizingMode: (settings.sell_sizing_mode as any) || "MIRROR_WHALE_SIZE",
      mirrorWhaleUsdPercent: Number(settings.mirror_whale_usd_percent) || 10,
      ignoreExposureCaps: settings.ignore_exposure_caps === true,
      // Trade execution mode: LIMIT (default, fetch price first) or MARKET (true market order)
      tradeExecutionMode: (settings.trade_execution_mode as any) || "LIMIT",
      // Initial wallet balance for TRUE P/L calculation
      initialWalletBalance: Number(settings.initial_wallet_balance) || undefined,
      // Adjust below-minimum BUY trades up instead of skipping
      adjustBelowMinimum: settings.adjust_below_minimum === true,
      // Minimum balance to enter new markets
      minBalanceNewMarket: (() => {
        const v = Number(settings.min_balance_new_market);
        return Number.isFinite(v) ? v : 100;
      })(),
    };
  }

  /**
   * Update system settings
   */
  async updateSettings(
    settings: Partial<SystemSettings>,
    updatedBy?: string,
  ): Promise<void> {
    const keyMap: Record<keyof SystemSettings, string> = {
      killSwitchActive: "kill_switch_active",
      globalExecutionEnabled: "global_execution_enabled",
      dryRunMode: "dry_run_mode",
      maxTradesPerMinute: "max_trades_per_minute",
      maxExposurePerMarket: "max_exposure_per_market",
      maxOpenPositions: "max_open_positions",
      // Position sizing settings
      tradePercent: "trade_percent",
      maxMarketPercent: "max_market_percent",
      accountBalance: "account_balance",
      tradingBasePnlOffset: "trading_base_pnl_offset",
      // Price deviation threshold
      defaultPriceDeviationThreshold: "default_price_deviation_threshold",
      // Policy knobs
      buyEnabled: "buy_enabled",
      buyTargetSpendUsd: "buy_target_spend_usd",
      buyMaxAgeSeconds: "buy_max_age_seconds",
      buyMinExpiryMinutes: "buy_min_expiry_minutes",
      allowMarketSports: "allow_market_sports",
      allowMarketCrypto: "allow_market_crypto",
      allowMarketPolitics: "allow_market_politics",
      allowMarketOther: "allow_market_other",
      minSellShares: "min_sell_shares",
      takeProfitEnabled: "take_profit_enabled",
      takeProfitThresholdPct: "take_profit_threshold_pct",
      takeProfitMinSellPercent: "take_profit_min_sell_percent",
      buySizingMode: "buy_sizing_mode",
      sellSizingMode: "sell_sizing_mode",
      mirrorWhaleUsdPercent: "mirror_whale_usd_percent",
      ignoreExposureCaps: "ignore_exposure_caps",
      tradeExecutionMode: "trade_execution_mode",
      initialWalletBalance: "initial_wallet_balance",
      minBalanceNewMarket: "min_balance_new_market",
      adjustBelowMinimum: "adjust_below_minimum",
    };

    for (const [key, value] of Object.entries(settings)) {
      const dbKey = keyMap[key as keyof SystemSettings];
      if (dbKey && value !== undefined) {
        // Upsert: try update first, then insert if not exists
        const existing = await db
          .select()
          .from(systemState)
          .where(eq(systemState.key, dbKey))
          .limit(1);

        if (existing.length > 0) {
          await db
            .update(systemState)
            .set({
              value: value as any,
              updatedAt: new Date(),
              updatedBy,
            })
            .where(eq(systemState.key, dbKey));
        } else {
          await db.insert(systemState).values({
            key: dbKey,
            value: value as any,
            updatedBy,
          });
        }

        // Special handling: when price deviation threshold changes, update ALL addresses
        if (
          key === "defaultPriceDeviationThreshold" &&
          typeof value === "number"
        ) {
          await db.update(watchedAddresses).set({
            priceDeviationThreshold: String(value),
            updatedAt: new Date(),
          });
          console.log(
            `[System] Updated price deviation threshold to ${value}% for all addresses`,
          );
        }
      }
    }
  }

  // ==========================================================================
  // WATCHED ADDRESSES
  // ==========================================================================

  /**
   * Add a new watched address
   */
  async addWatchedAddress(
    input: WatchedAddressInput,
  ): Promise<typeof watchedAddresses.$inferSelect> {
    // Check if address already exists and is active
    const existing = await db
      .select()
      .from(watchedAddresses)
      .where(
        and(
          eq(watchedAddresses.address, input.address.toLowerCase()),
          eq(watchedAddresses.isActive, true),
        ),
      )
      .limit(1);

    if (existing[0]) {
      throw new Error(`Address ${input.address} is already being watched`);
    }

    // For 0x addresses, set proxyWallet directly (it IS the wallet)
    const isWalletAddress = input.address.toLowerCase().startsWith("0x");
    const proxyWallet = isWalletAddress ? input.address.toLowerCase() : null;
    const normalizedLabel = input.label?.trim() ? input.label.trim() : null;

    const [address] = await db
      .insert(watchedAddresses)
      .values({
        address: input.address.toLowerCase(),
        proxyWallet: proxyWallet,
        label: normalizedLabel,
        executionEnabled: input.executionEnabled,
        percentScale: String(input.percentScale),
        mirrorWhaleUsdPercentOverride:
          input.mirrorWhaleUsdPercentOverride === null ||
          input.mirrorWhaleUsdPercentOverride === undefined
            ? null
            : String(input.mirrorWhaleUsdPercentOverride),
        priceDeviationThreshold: String(input.priceDeviationThreshold),
      })
      .returning();

    console.log(`[System] Added watched address: ${input.address}`);
    return address!;
  }

  /**
   * Update a watched address
   */
  async updateWatchedAddress(
    id: string,
    input: UpdateWatchedAddress,
  ): Promise<typeof watchedAddresses.$inferSelect | null> {
    const updateData: Record<string, unknown> = { updatedAt: new Date() };

    if (input.label !== undefined) {
      const normalizedLabel = input.label?.trim() ? input.label.trim() : null;
      updateData.label = normalizedLabel;
    }
    if (input.executionEnabled !== undefined)
      updateData.executionEnabled = input.executionEnabled;
    if (input.percentScale !== undefined)
      updateData.percentScale = String(input.percentScale);
    if (input.mirrorWhaleUsdPercentOverride !== undefined) {
      updateData.mirrorWhaleUsdPercentOverride =
        input.mirrorWhaleUsdPercentOverride === null
          ? null
          : String(input.mirrorWhaleUsdPercentOverride);
    }
    if (input.priceDeviationThreshold !== undefined)
      updateData.priceDeviationThreshold = String(
        input.priceDeviationThreshold,
      );

    const [updated] = await db
      .update(watchedAddresses)
      .set(updateData)
      .where(eq(watchedAddresses.id, id))
      .returning();

    return updated || null;
  }

  /**
   * Remove a watched address
   * This sets the address as inactive but preserves history
   */
  async removeWatchedAddress(id: string): Promise<void> {
    await db
      .update(watchedAddresses)
      .set({
        isActive: false,
        executionEnabled: false,
        removedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(watchedAddresses.id, id));

    console.log(`[System] Removed watched address: ${id}`);
  }

  /**
   * Get all watched addresses
   */
  async getWatchedAddresses(
    includeRemoved = false,
  ): Promise<(typeof watchedAddresses.$inferSelect)[]> {
    if (includeRemoved) {
      return db
        .select()
        .from(watchedAddresses)
        .orderBy(desc(watchedAddresses.createdAt));
    }

    return db
      .select()
      .from(watchedAddresses)
      .where(isNull(watchedAddresses.removedAt))
      .orderBy(desc(watchedAddresses.createdAt));
  }

  /**
   * Get a single watched address by ID
   */
  async getWatchedAddress(
    id: string,
  ): Promise<typeof watchedAddresses.$inferSelect | null> {
    const [address] = await db
      .select()
      .from(watchedAddresses)
      .where(eq(watchedAddresses.id, id))
      .limit(1);

    return address || null;
  }

  // ==========================================================================
  // P/L CALCULATIONS
  // ==========================================================================

  /**
   * Calculate P/L for a specific watched address
   */
  async calculateAddressPnl(watchedAddressId: string): Promise<{
    realizedPnl: string;
    unrealizedPnl: string;
    totalPnl: string;
    openPositionsCount: number;
    totalTradesCount: number;
  }> {
    // Get realized P/L from positions
    const positionPnl = await db
      .select({
        realizedPnl: sql<string>`coalesce(sum(${positions.realizedPnl}), 0)`,
        // Only open positions can contribute unrealized P/L.
        // This makes the dashboard resilient to any stale unrealized values left on closed rows.
        unrealizedPnl: sql<string>`coalesce(sum(${positions.unrealizedPnl}) filter (where ${positions.isOpen} = true), 0)`,
        openCount: sql<number>`count(*) filter (where ${positions.isOpen} = true)`,
      })
      .from(positions)
      .where(eq(positions.watchedAddressId, watchedAddressId));

    const tradesCount = await db
      .select({ count: sql<number>`count(*)` })
      .from(executedTrades)
      .where(eq(executedTrades.watchedAddressId, watchedAddressId));

    const realized = new Decimal(positionPnl[0]?.realizedPnl || "0");
    const unrealized = new Decimal(positionPnl[0]?.unrealizedPnl || "0");
    const total = realized.plus(unrealized);

    return {
      realizedPnl: realized.toFixed(8),
      unrealizedPnl: unrealized.toFixed(8),
      totalPnl: total.toFixed(8),
      openPositionsCount: Number(positionPnl[0]?.openCount || 0),
      totalTradesCount: Number(tradesCount[0]?.count || 0),
    };
  }

  /**
   * Calculate global P/L across all addresses
   */
  async calculateGlobalPnl(): Promise<{
    realizedPnl: string;
    unrealizedPnl: string;
    totalPnl: string;
    openPositionsCount: number;
    openPositionsCost: string;
    totalTradesCount: number;
    addressesCount: number;
    activeAddressesCount: number;
    peakInvested: string;
  }> {
    // Get realized P/L from all positions
    const positionPnl = await db
      .select({
        realizedPnl: sql<string>`coalesce(sum(${positions.realizedPnl}), 0)`,
        // Only open positions can contribute unrealized P/L.
        unrealizedPnl: sql<string>`coalesce(sum(${positions.unrealizedPnl}) filter (where ${positions.isOpen} = true), 0)`,
        openCount: sql<number>`count(*) filter (where ${positions.isOpen} = true)`,
        openCost: sql<string>`coalesce(sum(${positions.totalCost}) filter (where ${positions.isOpen} = true), 0)`,
      })
      .from(positions);

    const tradesCount = await db
      .select({ count: sql<number>`count(*)` })
      .from(executedTrades);

    const addressesCount = await db
      .select({ count: sql<number>`count(*)` })
      .from(watchedAddresses)
      .where(eq(watchedAddresses.isActive, true));

    const activeAddressesCount = await db
      .select({ count: sql<number>`count(*)` })
      .from(watchedAddresses)
      .where(
        and(
          eq(watchedAddresses.isActive, true),
          eq(watchedAddresses.executionEnabled, true),
        ),
      );

    // Peak invested: highest max_invested_amount across all execution-enabled addresses
    const peakInvestedResult = await db
      .select({
        peak: sql<string>`coalesce(max(${watchedAddresses.maxInvestedAmount}), 0)`,
      })
      .from(watchedAddresses)
      .where(eq(watchedAddresses.executionEnabled, true));

    const realized = new Decimal(positionPnl[0]?.realizedPnl || "0");
    const unrealized = new Decimal(positionPnl[0]?.unrealizedPnl || "0");
    const total = realized.plus(unrealized);

    return {
      realizedPnl: realized.toFixed(8),
      unrealizedPnl: unrealized.toFixed(8),
      totalPnl: total.toFixed(8),
      openPositionsCount: Number(positionPnl[0]?.openCount || 0),
      openPositionsCost: positionPnl[0]?.openCost || "0",
      totalTradesCount: Number(tradesCount[0]?.count || 0),
      addressesCount: Number(addressesCount[0]?.count || 0),
      activeAddressesCount: Number(activeAddressesCount[0]?.count || 0),
      peakInvested: peakInvestedResult[0]?.peak || "0",
    };
  }

  /**
   * Create a P/L snapshot
   */
  async createPnlSnapshot(
    watchedAddressId?: string,
    snapshotType: "hourly" | "daily" | "manual" = "manual",
  ): Promise<void> {
    if (watchedAddressId) {
      const pnl = await this.calculateAddressPnl(watchedAddressId);

      await db.insert(pnlSnapshots).values({
        watchedAddressId,
        snapshotType,
        realizedPnl: pnl.realizedPnl,
        unrealizedPnl: pnl.unrealizedPnl,
        totalPnl: pnl.totalPnl,
        openPositionsCount: pnl.openPositionsCount,
        totalTradesCount: pnl.totalTradesCount,
        winningTradesCount: 0, // TODO: Calculate
        losingTradesCount: 0, // TODO: Calculate
      });
    } else {
      const pnl = await this.calculateGlobalPnl();

      await db.insert(pnlSnapshots).values({
        watchedAddressId: null,
        snapshotType,
        realizedPnl: pnl.realizedPnl,
        unrealizedPnl: pnl.unrealizedPnl,
        totalPnl: pnl.totalPnl,
        openPositionsCount: pnl.openPositionsCount,
        totalTradesCount: pnl.totalTradesCount,
        winningTradesCount: 0,
        losingTradesCount: 0,
      });
    }
  }

  // ==========================================================================
  // STATISTICS
  // ==========================================================================

  /**
   * Get dashboard statistics
   */
  async getDashboardStats(): Promise<{
    globalPnl: Awaited<ReturnType<SystemService["calculateGlobalPnl"]>>;
    settings: SystemSettings;
    recentTrades: number;
    recentSkipped: number;
    rateLimiterStatus: { read: number; trade: number };
  }> {
    const globalPnl = await this.calculateGlobalPnl();
    const settings = await this.getSettings();

    // Count trades in last hour
    const hourAgo = new Date(Date.now() - 3600000);
    const recentTrades = await db
      .select({ count: sql<number>`count(*)` })
      .from(executedTrades)
      .where(sql`${executedTrades.createdAt} > ${hourAgo}`);

    const recentSkipped = await db
      .select({ count: sql<number>`count(*)` })
      .from(skippedTrades)
      .where(sql`${skippedTrades.createdAt} > ${hourAgo}`);

    return {
      globalPnl,
      settings,
      recentTrades: Number(recentTrades[0]?.count || 0),
      recentSkipped: Number(recentSkipped[0]?.count || 0),
      rateLimiterStatus: { read: 0, trade: 0 }, // Will be set by caller
    };
  }
}

// Singleton instance
let systemInstance: SystemService | null = null;

export function getSystemService(): SystemService {
  if (!systemInstance) {
    systemInstance = new SystemService();
  }
  return systemInstance;
}
