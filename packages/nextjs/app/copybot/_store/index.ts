import { API_URL } from "../_utils/apiUrl";
import { create } from "zustand";

// Types
export interface WatchedAddress {
  id: string;
  address: string;
  label: string | null;
  proxyWallet: string | null;
  isActive: boolean;
  executionEnabled: boolean;
  percentScale: string;
  mirrorWhaleUsdPercentOverride?: string | null;
  priceDeviationThreshold: string;
  maxInvestedAmount?: string | null;
  lastObservedTradeId: string | null;
  lastObservedAt: string | null;
  createdAt: string;
  removedAt: string | null;
  stats?: {
    realizedPnl: string;
    unrealizedPnl: string;
    totalPnl: string;
    openPositionsCount: number;
    totalTradesCount: number;
  };
}

export interface SystemSettings {
  killSwitchActive: boolean;
  globalExecutionEnabled: boolean;
  dryRunMode: boolean;
  maxTradesPerMinute: number;
  maxExposurePerMarket: number;
  maxOpenPositions: number;
  // Position sizing
  tradePercent: number;
  maxMarketPercent: number;
  accountBalance: number;
  tradingBasePnlOffset: number;
  defaultPriceDeviationThreshold?: number;
  // Policy knobs
  buyEnabled?: boolean;
  buyTargetSpendUsd?: number;
  buyMaxAgeSeconds?: number;
  buyMinExpiryMinutes?: number;
  allowMarketSports?: boolean;
  allowMarketCrypto?: boolean;
  allowMarketPolitics?: boolean;
  allowMarketOther?: boolean;
  minSellShares?: number;
  takeProfitEnabled?: boolean;
  takeProfitThresholdPct?: number;
  takeProfitMinSellPercent?: number;
  buySizingMode?: "TARGET_SPEND" | "MIRROR_WHALE_SIZE" | "MIRROR_WHALE_USD_PERCENT";
  sellSizingMode?: "PROPORTIONAL" | "MIRROR_WHALE_SIZE" | "MIRROR_WHALE_USD_PERCENT";
  mirrorWhaleUsdPercent?: number;
  ignoreExposureCaps?: boolean;
  // Minimum balance to enter a new market (skip BUY if below this and no existing position)
  minBalanceNewMarket?: number;
  // When true, adjust BUY trades below Polymarket minimum up to $1.15 instead of skipping
  adjustBelowMinimum?: boolean;
  // Trade execution mode:
  // - LIMIT: FAK order at current bid/ask (spread-aware pricing, no retry)
  // - MARKET_FOK: Market order, must fill 100% or cancel entirely
  // - MARKET_FAK: Market order, fills what's available, cancels rest
  tradeExecutionMode?: "LIMIT" | "MARKET" | "MARKET_FOK" | "MARKET_FAK";
}

export interface GlobalPnl {
  realizedPnl: string;
  unrealizedPnl: string;
  totalPnl: string;
  openPositionsCount: number;
  openPositionsCost?: string;
  totalTradesCount: number;
  addressesCount: number;
  activeAddressesCount: number;
  peakInvested?: string;
  // TRUE P/L = Current Portfolio - Initial Balance (actual money gained/lost)
  truePnl?: string | null;
  initialWalletBalance?: number | null;
  currentPortfolio?: string;
}

interface RateLimiterDetail {
  available: number;
  max: number;
  refillRatePerSec: number;
  timeToFullMs: number;
  callsLastMinute: number;
  limitPerMinute: number;
}

export interface RealtimeStats {
  timestamp: string;
  apiRequests: {
    read: {
      lastSecond: number;
      last5Seconds: number;
      last10Seconds: number;
      lastMinute: number;
      limitPerSecond: number;
      limitPerMinute: number;
      tokensAvailable: number;
      tokensMax: number;
      utilizationPct: number;
    };
    trade: {
      lastSecond: number;
      last5Seconds: number;
      last10Seconds: number;
      lastMinute: number;
      limitPerSecond: number;
      limitPerMinute: number;
      tokensAvailable: number;
      tokensMax: number;
      utilizationPct: number;
    };
  };
  tradeActivity: {
    observed: { lastSecond: number; last10Seconds: number; lastMinute: number; last5Minutes: number };
    executed: { lastSecond: number; last10Seconds: number; lastMinute: number; last5Minutes: number };
    skipped: { lastSecond: number; last10Seconds: number; lastMinute: number; last5Minutes: number };
  };
  telemetry: {
    uptimeSeconds: number;
    totalReadRequests: number;
    totalTradeRequests: number;
    rateLimitedRead: number;
    rateLimitedTrade: number;
    lastReadLatencyMs: number;
    lastTradeLatencyMs: number;
    last429: unknown;
  };
  watcher: {
    isRunning: boolean;
    activeWallets: number;
    startedAt: string | null;
    uptimeMs: number | null;
  };
}

export interface PositionSizing {
  // Actual wallet balance (USDC.e), used to compute position sizing in live mode
  walletBalance: number;
  // Simulated wallet balance for dry run (tracks actual cash flow through trades)
  simulatedWalletBalance: number;
  // Historical realized P/L (for display)
  totalRealizedPnl: number;
  tradePercent: number;
  maxMarketPercent: number;
  tradeAmount: number; // What each trade will be ($)
  maxPerMarket: number; // Max exposure per market ($)
}

export interface SystemStatus {
  settings: SystemSettings;
  globalPnl: GlobalPnl;
  rateLimiterStatus: { read: number; trade: number };
  rateLimiterDetailed: { read: RateLimiterDetail; trade: RateLimiterDetail };
  tradeStream?: {
    enabled: boolean;
    connected: boolean;
    reconnectAttempt: number;
    lastMessageAt: string | null;
    lastSubscribedAt: string | null;
    assetsCount: number;
    latency?: {
      avgMs: number;
      p50Ms: number;
      p90Ms: number;
      p95Ms: number;
      count: number;
      lastStreamReceivedAt: string | null;
    };
  };
  watcher?: {
    isRunning: boolean;
    startedAt: string | null;
    uptimeMs: number | null;
  };
  recentErrorsCount: number;
  positionSizing?: PositionSizing;
}

export interface ExecutedTrade {
  id: string;
  executionIntentId?: string | null;
  observedTradeId?: string | null;
  orderId: string | null;
  marketId: string;
  outcomeId: string;
  side: string;
  requestedPrice: string;
  executedPrice: string | null;
  requestedSize: string;
  executedSize: string | null;
  slippage: string | null;
  realizedPnl: string | null;
  status: string;
  executionLatencyMs: number | null;
  signalLatencyMs?: number | null;
  executedAt: string | null;
  position?: {
    averageEntryPrice: string | null;
    isOpen: boolean | null;
  };
  watchedAddress?: {
    id: string;
    address: string;
    label: string | null;
    proxyWallet: string | null;
  };
  market?: {
    marketSlug: string | null;
    marketQuestion: string | null;
    outcomeName: string | null;
    eventSlug: string | null;
  };
  // Whale vs our price comparison
  whalePrice: number | null;
  whalePriceDiff: number | null;
  whalePriceDiffPct: number | null;
}

export interface SkippedTrade {
  id: string;
  reason: string;
  sourcePrice: string;
  currentPrice: string | null;
  priceDeviation: string | null;
  thresholdAtTime: string | null;
  createdAt: string;
  whaleTradeAt: string | null;
  attemptDelayMs: number | null;
  watchedAddress?: {
    id: string;
    address: string;
    label: string | null;
    proxyWallet: string | null;
  };
  observedTrade?: {
    marketId: string;
    marketSlug: string | null;
    marketQuestion: string | null;
    outcomeName: string | null;
    side: string;
    size: string;
  };
}

export interface ObservedTrade {
  id: string;
  sourceTradeId: string;
  marketId: string;
  marketSlug: string | null;
  marketQuestion: string | null;
  outcomeId: string;
  outcomeName: string | null;
  side: string;
  price: string;
  size: string;
  totalValue: string;
  executedAt: string;
  createdAt: string;
  watchedAddress?: {
    id: string;
    address: string;
    label: string | null;
    proxyWallet: string | null;
  };
  // P/L tracking fields
  currentPrice: number | null;
  estimatedPnl: string | null;
  pnlPercent: string | null;
  // Execution status
  executionStatus: "executed" | "skipped" | "pending" | "failed" | "cancelled" | "no_action";
  skipReason: string | null;
  detectionDelayMs: number | null;
  executionDelayMs: number | null;
  // Price tracking
  priceAtDetection: number | null;
  detectionSlippage: number | null;
  // For executed trades
  ourExecutedPrice: number | null;
  whalePriceDiffPct: number | null;
  ourExecutedSize: number | null;
  ourRequestedSize: number | null;
  totalCost: number | null;
  realizedPnl: number | null;
  executionLatencyMs: number | null;
  executedTradeStatus: string | null;
  // For pending trades
  scaledSize: number | null;
  intentCreatedAt: string | null;
  intentStatus: string | null;
  // For skipped trades
  skipSourcePrice: number | null;
  skipCurrentPrice: number | null;
  skipPriceDeviation: number | null;
}

interface PendingIntent {
  id: string;
  observedTradeId: string;
  watchedAddressId: string;
  status: string;
  marketId: string;
  outcomeId: string;
  side: string;
  sourcePrice: string;
  sourceSize: string;
  scaledSize: string;
  createdAt: string;
  watchedAddress?: {
    id: string;
    address: string;
    label?: string;
    proxyWallet?: string;
  };
  observedTrade?: {
    marketSlug?: string;
    marketQuestion?: string;
    outcomeName?: string;
  };
}

interface CopyBotState {
  // Data
  status: SystemStatus | null;
  realtimeStats: RealtimeStats | null;
  addresses: WatchedAddress[];
  executedTrades: ExecutedTrade[];
  skippedTrades: SkippedTrade[];
  observedTrades: ObservedTrade[];
  pendingIntents: PendingIntent[];

  // Loading states
  isLoading: boolean;
  isLoadingTrades: boolean;
  isLoadingMore: boolean;

  // Pagination state
  observedPage: number;
  executedPage: number;
  skippedPage: number;
  hasMoreObserved: boolean;
  hasMoreExecuted: boolean;
  hasMoreSkipped: boolean;

  // Errors
  error: string | null;

  // Backend connectivity
  backendConnected: boolean;
  lastBackendResponse: number | null; // timestamp of last successful fetch

  // Selected address for filtering
  selectedAddressId: string | null;

  // Actions
  fetchStatus: () => Promise<void>;
  fetchRealtimeStats: () => Promise<void>;
  fetchAddresses: () => Promise<void>;
  fetchExecutedTrades: (page?: number, addressId?: string, append?: boolean) => Promise<void>;
  fetchSkippedTrades: (page?: number, addressId?: string, append?: boolean) => Promise<void>;
  fetchObservedTrades: (page?: number, addressId?: string, append?: boolean) => Promise<void>;
  fetchPendingIntents: () => Promise<void>;
  loadMoreObserved: () => Promise<void>;
  loadMoreExecuted: () => Promise<void>;
  loadMoreSkipped: () => Promise<void>;
  resetTradesPagination: () => void;
  addAddress: (address: string, label?: string) => Promise<void>;
  updateAddress: (id: string, data: Partial<WatchedAddress>) => Promise<void>;
  removeAddress: (id: string) => Promise<void>;
  toggleKillSwitch: (active: boolean) => Promise<void>;
  updateSettings: (settings: Partial<SystemSettings>) => Promise<{ success: boolean; error?: string }>;
  resetDryRun: (force?: boolean) => Promise<
    | { success: true; sessionId: string; archivedCount: number }
    | {
        success: false;
        archiveFailed: true;
        tradeCount: number;
        error?: string;
        message?: string;
      }
    | { success: false; error: string }
  >;
  resetTradingBasePnl: () => Promise<void>;
  setSelectedAddressId: (id: string | null) => void;
  clearError: () => void;
}

export const useCopyBotStore = create<CopyBotState>((set, get) => ({
  // Initial state
  status: null,
  realtimeStats: null,
  addresses: [],
  executedTrades: [],
  skippedTrades: [],
  observedTrades: [],
  pendingIntents: [],
  isLoading: false,
  isLoadingTrades: false,
  isLoadingMore: false,
  observedPage: 1,
  executedPage: 1,
  skippedPage: 1,
  hasMoreObserved: true,
  hasMoreExecuted: true,
  hasMoreSkipped: true,
  error: null,
  backendConnected: true,
  lastBackendResponse: null,
  selectedAddressId: null,

  // Fetch realtime stats (API usage and trade activity)
  fetchRealtimeStats: async () => {
    try {
      const response = await fetch(`${API_URL}/api/system/realtime-stats`);
      const data = await response.json();
      if (data.success) {
        set({ realtimeStats: data.data });
      }
    } catch {
      // Silent fail - this is optional monitoring data
    }
  },

  // Fetch system status
  fetchStatus: async () => {
    try {
      const res = await fetch(`${API_URL}/api/system/status`);
      const data = await res.json();
      if (data.success) {
        set({ status: data.data, backendConnected: true, lastBackendResponse: Date.now() });
      } else {
        set({ backendConnected: false });
      }
    } catch {
      set({ backendConnected: false });
    }
  },

  // Fetch watched addresses
  fetchAddresses: async () => {
    set({ isLoading: true });
    try {
      const res = await fetch(`${API_URL}/api/addresses?includeRemoved=true`);
      const data = await res.json();
      if (data.success) {
        set({ addresses: data.data, isLoading: false });
      } else {
        const errorMsg = typeof data.error === "string" ? data.error : "Failed to fetch addresses";
        set({ error: errorMsg, isLoading: false });
      }
    } catch {
      set({ error: "Failed to fetch addresses", isLoading: false });
    }
  },

  // Fetch executed trades
  fetchExecutedTrades: async (page = 1, addressId?: string, append = false) => {
    if (append) {
      set({ isLoadingMore: true });
    } else {
      set({ isLoadingTrades: true });
    }
    try {
      let url = `${API_URL}/api/trades/executed?page=${page}&limit=20`;
      if (addressId) {
        url += `&watchedAddressId=${addressId}`;
      }
      const res = await fetch(url);
      const data = await res.json();
      if (data.success) {
        const newTrades = data.data;
        const hasMore = newTrades.length === 20;
        if (append) {
          set(state => ({
            executedTrades: [...state.executedTrades, ...newTrades],
            executedPage: page,
            hasMoreExecuted: hasMore,
            isLoadingMore: false,
          }));
        } else {
          set({
            executedTrades: newTrades,
            executedPage: 1,
            hasMoreExecuted: hasMore,
            isLoadingTrades: false,
          });
        }
      }
    } catch (error) {
      console.error("Failed to fetch trades:", error);
      set({ isLoadingTrades: false, isLoadingMore: false });
    }
  },

  // Fetch skipped trades
  fetchSkippedTrades: async (page = 1, addressId?: string, append = false) => {
    if (append) {
      set({ isLoadingMore: true });
    } else {
      set({ isLoadingTrades: true });
    }
    try {
      let url = `${API_URL}/api/trades/skipped?page=${page}&limit=20`;
      if (addressId) {
        url += `&watchedAddressId=${addressId}`;
      }
      const res = await fetch(url);
      const data = await res.json();
      if (data.success) {
        const newTrades = data.data;
        const hasMore = newTrades.length === 20;
        if (append) {
          set(state => ({
            skippedTrades: [...state.skippedTrades, ...newTrades],
            skippedPage: page,
            hasMoreSkipped: hasMore,
            isLoadingMore: false,
          }));
        } else {
          set({
            skippedTrades: newTrades,
            skippedPage: 1,
            hasMoreSkipped: hasMore,
            isLoadingTrades: false,
          });
        }
      }
    } catch (error) {
      console.error("Failed to fetch skipped trades:", error);
      set({ isLoadingTrades: false, isLoadingMore: false });
    }
  },

  // Fetch observed trades (raw trades from watched wallets)
  fetchObservedTrades: async (page = 1, addressId?: string, append = false) => {
    if (append) {
      set({ isLoadingMore: true });
    } else {
      set({ isLoadingTrades: true });
    }
    try {
      let url = `${API_URL}/api/trades/observed?page=${page}&limit=20`;
      // Hide observed trades for paused wallets (executionEnabled=false)
      url += `&includePaused=false`;
      if (addressId) {
        url += `&watchedAddressId=${addressId}`;
      }
      const res = await fetch(url);
      const data = await res.json();
      if (data.success) {
        const newTrades = data.data;
        const hasMore = newTrades.length === 20;
        if (append) {
          set(state => ({
            observedTrades: [...state.observedTrades, ...newTrades],
            observedPage: page,
            hasMoreObserved: hasMore,
            isLoadingMore: false,
          }));
        } else {
          set({
            observedTrades: newTrades,
            observedPage: 1,
            hasMoreObserved: hasMore,
            isLoadingTrades: false,
          });
        }
      }
    } catch (error) {
      console.error("Failed to fetch observed trades:", error);
      set({ isLoadingTrades: false, isLoadingMore: false });
    }
  },

  // Fetch pending execution intents (stuck trades waiting to be processed)
  fetchPendingIntents: async () => {
    try {
      const res = await fetch(`${API_URL}/api/trades/pending?limit=50`);
      const data = await res.json();
      if (data.success) {
        set({ pendingIntents: data.data });
      }
    } catch (error) {
      console.error("Failed to fetch pending intents:", error);
    }
  },

  // Load more functions for infinite scroll
  loadMoreObserved: async () => {
    const { observedPage, hasMoreObserved, isLoadingMore, selectedAddressId } = get();
    if (!hasMoreObserved || isLoadingMore) return;
    await get().fetchObservedTrades(observedPage + 1, selectedAddressId || undefined, true);
  },

  loadMoreExecuted: async () => {
    const { executedPage, hasMoreExecuted, isLoadingMore, selectedAddressId } = get();
    if (!hasMoreExecuted || isLoadingMore) return;
    await get().fetchExecutedTrades(executedPage + 1, selectedAddressId || undefined, true);
  },

  loadMoreSkipped: async () => {
    const { skippedPage, hasMoreSkipped, isLoadingMore, selectedAddressId } = get();
    if (!hasMoreSkipped || isLoadingMore) return;
    await get().fetchSkippedTrades(skippedPage + 1, selectedAddressId || undefined, true);
  },

  resetTradesPagination: () => {
    set({
      observedPage: 1,
      executedPage: 1,
      skippedPage: 1,
      hasMoreObserved: true,
      hasMoreExecuted: true,
      hasMoreSkipped: true,
    });
  },

  // Add a new address
  addAddress: async (address: string, label?: string) => {
    set({ isLoading: true, error: null });
    try {
      const res = await fetch(`${API_URL}/api/addresses`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address, label }),
      });
      const data = await res.json();
      if (data.success) {
        await get().fetchAddresses();
      } else {
        // Handle error - could be string or object
        const errorMsg =
          typeof data.error === "string" ? data.error : data.error?.issues?.[0]?.message || "Failed to add address";
        set({ error: errorMsg, isLoading: false });
      }
    } catch {
      set({ error: "Failed to add address", isLoading: false });
    }
  },

  // Update an address
  updateAddress: async (id: string, updateData: Partial<WatchedAddress>) => {
    try {
      const res = await fetch(`${API_URL}/api/addresses/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updateData),
      });
      const data = await res.json();
      if (data.success) {
        await get().fetchAddresses();
      } else {
        const errorMsg = typeof data.error === "string" ? data.error : "Failed to update address";
        set({ error: errorMsg });
      }
    } catch {
      set({ error: "Failed to update address" });
    }
  },

  // Remove an address
  removeAddress: async (id: string) => {
    try {
      const res = await fetch(`${API_URL}/api/addresses/${id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (data.success) {
        await get().fetchAddresses();
      } else {
        const errorMsg = typeof data.error === "string" ? data.error : "Failed to remove address";
        set({ error: errorMsg });
      }
    } catch {
      set({ error: "Failed to remove address" });
    }
  },

  // Toggle kill switch
  toggleKillSwitch: async (active: boolean) => {
    try {
      const endpoint = active ? "activate" : "deactivate";
      const res = await fetch(`${API_URL}/api/system/kill-switch/${endpoint}`, {
        method: "POST",
      });
      const data = await res.json();
      if (data.success) {
        await get().fetchStatus();
      } else {
        const errorMsg = typeof data.error === "string" ? data.error : "Failed to toggle kill switch";
        set({ error: errorMsg });
      }
    } catch {
      set({ error: "Failed to toggle kill switch" });
    }
  },

  // Update settings
  updateSettings: async (settings: Partial<SystemSettings>) => {
    try {
      const res = await fetch(`${API_URL}/api/system/settings`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      });
      const data = await res.json();
      if (data.success) {
        await get().fetchStatus();
        return { success: true };
      } else {
        const errorMsg = typeof data.error === "string" ? data.error : "Failed to update settings";
        set({ error: errorMsg });
        return { success: false, error: errorMsg };
      }
    } catch {
      const errorMsg = "Failed to update settings";
      set({ error: errorMsg });
      return { success: false, error: errorMsg };
    }
  },

  // Reset dry run - clear all trade data
  // Returns { success, archiveFailed?, tradeCount?, message? } for UI to handle
  resetDryRun: async (force = false) => {
    set({ isLoading: true, error: null });
    try {
      const url = force ? `${API_URL}/api/system/reset?force=true` : `${API_URL}/api/system/reset`;
      const res = await fetch(url, {
        method: "POST",
      });
      const data = await res.json();
      if (data.success) {
        // Refresh all data
        await get().fetchStatus();
        await get().fetchAddresses();
        await get().fetchExecutedTrades();
        set({ isLoading: false });
        return { success: true, sessionId: data.sessionId, archivedCount: data.archivedCount };
      } else {
        // Check if this is an archive failure (needs user decision)
        if (data.archiveFailed) {
          set({ isLoading: false });
          return {
            success: false,
            archiveFailed: true,
            tradeCount: data.tradeCount,
            error: data.error,
            message: data.message,
          };
        }
        const errorMsg = typeof data.error === "string" ? data.error : "Failed to reset";
        set({ error: errorMsg, isLoading: false });
        return { success: false, error: errorMsg };
      }
    } catch {
      set({ error: "Failed to reset dry run", isLoading: false });
      return { success: false, error: "Failed to reset dry run" };
    }
  },

  // Reset Trading Base P/L - zeros out the P/L component while keeping history
  resetTradingBasePnl: async () => {
    set({ isLoading: true, error: null });
    try {
      const res = await fetch(`${API_URL}/api/system/reset-trading-base-pnl`, {
        method: "POST",
      });
      const data = await res.json();
      if (data.success) {
        // Refresh status to show updated Trading Base
        await get().fetchStatus();
        set({ isLoading: false });
      } else {
        const errorMsg = typeof data.error === "string" ? data.error : "Failed to reset Trading Base P/L";
        set({ error: errorMsg, isLoading: false });
      }
    } catch {
      set({ error: "Failed to reset Trading Base P/L", isLoading: false });
    }
  },

  setSelectedAddressId: (id: string | null) => {
    set({ selectedAddressId: id });
  },

  clearError: () => set({ error: null }),
}));
