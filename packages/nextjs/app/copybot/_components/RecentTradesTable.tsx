"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import Link from "next/link";
import { useCopyBotStore, ExecutedTrade, SkippedTrade, ObservedTrade } from "../_store";

type Tab = "observed" | "pending" | "executed" | "skipped";
type SideFilter = "ALL" | "BUY" | "SELL" | "REDEEM";

// Helper to extract parent event slug from outcome-specific slugs
// e.g., "crint-aus-gbr-2026-01-03-aus" → "crint-aus-gbr-2026-01-03"
function getEventSlug(slug: string): string {
  // Match date pattern YYYY-MM-DD and strip anything after it
  const dateMatch = slug.match(/^(.+-\d{4}-\d{2}-\d{2})/);
  if (dateMatch) {
    return dateMatch[1];
  }
  return slug;
}

export function RecentTradesTable() {
  const {
    executedTrades,
    skippedTrades,
    observedTrades,
    pendingIntents,
    fetchExecutedTrades,
    fetchSkippedTrades,
    fetchObservedTrades,
    fetchPendingIntents,
    loadMoreObserved,
    loadMoreExecuted,
    loadMoreSkipped,
    resetTradesPagination,
    isLoadingTrades,
    isLoadingMore,
    hasMoreObserved,
    hasMoreExecuted,
    hasMoreSkipped,
    selectedAddressId,
  } = useCopyBotStore();

  const [activeTab, setActiveTab] = useState<Tab>("observed");
  const [sideFilter, setSideFilter] = useState<SideFilter>("ALL");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Refresh all trades
  const handleRefreshAll = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([
        fetchObservedTrades(1, selectedAddressId || undefined),
        fetchPendingIntents(),
        fetchExecutedTrades(1, selectedAddressId || undefined),
        fetchSkippedTrades(1, selectedAddressId || undefined),
      ]);
    } finally {
      setIsRefreshing(false);
    }
  }, [selectedAddressId, fetchObservedTrades, fetchPendingIntents, fetchExecutedTrades, fetchSkippedTrades]);

  // Handle scroll for infinite loading
  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || isLoadingMore) return;

    const { scrollTop, scrollHeight, clientHeight } = container;
    const nearBottom = scrollTop + clientHeight >= scrollHeight - 100;

    if (nearBottom) {
      if (activeTab === "observed") {
        loadMoreObserved();
      } else if (activeTab === "executed") {
        loadMoreExecuted();
      } else if (activeTab === "skipped") {
        loadMoreSkipped();
      }
    }
  }, [activeTab, isLoadingMore, loadMoreObserved, loadMoreExecuted, loadMoreSkipped]);

  // Reset pagination when tab changes
  useEffect(() => {
    resetTradesPagination();
  }, [activeTab, selectedAddressId, resetTradesPagination]);

  useEffect(() => {
    const fetchTrades = () => {
      if (activeTab === "observed") {
        fetchObservedTrades(1, selectedAddressId || undefined);
      } else if (activeTab === "pending") {
        fetchPendingIntents();
      } else if (activeTab === "executed") {
        fetchExecutedTrades(1, selectedAddressId || undefined);
      } else {
        fetchSkippedTrades(1, selectedAddressId || undefined);
      }
    };

    // Initial fetch
    fetchTrades();

    // Auto-refresh every 5 seconds for pending (important!), 10 for observed, 15 for others
    const interval = setInterval(
      fetchTrades,
      activeTab === "pending" ? 5000 : activeTab === "observed" ? 10000 : 15000
    );

    return () => clearInterval(interval);
  }, [activeTab, selectedAddressId, fetchExecutedTrades, fetchSkippedTrades, fetchObservedTrades, fetchPendingIntents]);

  return (
    <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl overflow-hidden h-[calc(100vh-280px)] min-h-[400px] max-h-[800px] flex flex-col">
      <div className="p-4 border-b border-slate-700/50 shrink-0">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-3 shrink-0">
            <h2 className="text-lg font-semibold text-white">Recent Trades</h2>
            <button
              onClick={handleRefreshAll}
              disabled={isRefreshing}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 transition-colors"
              title="Refresh all trades"
            >
              <svg
                className={`w-4 h-4 text-slate-400 ${isRefreshing ? "animate-spin" : ""}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* Side Filter */}
            <div className="flex bg-slate-800 rounded-lg p-1">
              {(["ALL", "BUY", "SELL", "REDEEM"] as SideFilter[]).map((side) => (
                <button
                  key={side}
                  onClick={() => setSideFilter(side)}
                  className={`px-2 py-1 text-xs rounded-md transition-colors ${
                    sideFilter === side
                      ? side === "BUY"
                        ? "bg-emerald-600 text-white"
                        : side === "SELL"
                        ? "bg-red-600 text-white"
                        : side === "REDEEM"
                        ? "bg-purple-600 text-white"
                        : "bg-slate-600 text-white"
                      : "text-slate-400 hover:text-white"
                  }`}
                >
                  {side}
                </button>
              ))}
            </div>
            {/* Status Filter */}
            <div className="flex bg-slate-800 rounded-lg p-1">
              <button
                onClick={() => setActiveTab("observed")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  activeTab === "observed"
                    ? "bg-cyan-600 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Observed
              </button>
              <button
                onClick={() => setActiveTab("pending")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  activeTab === "pending"
                    ? "bg-orange-600 text-white"
                    : pendingIntents.length > 0
                    ? "text-orange-400 hover:text-orange-300"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Pending {pendingIntents.length > 0 && `(${pendingIntents.length})`}
              </button>
              <button
                onClick={() => setActiveTab("executed")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  activeTab === "executed"
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Executed
              </button>
              <button
                onClick={() => setActiveTab("skipped")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  activeTab === "skipped"
                    ? "bg-amber-600 text-white"
                    : "text-slate-400 hover:text-white"
                }`}
              >
                Skipped
              </button>
            </div>
          </div>
        </div>
        {selectedAddressId && (
          <div className="mt-2 text-sm text-indigo-400">
            Filtered by selected address
          </div>
        )}
      </div>

      <div 
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-auto"
      >
        {isLoadingTrades ? (
          <div className="p-8 text-center">
            <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
          </div>
        ) : activeTab === "observed" ? (
          <>
            <ObservedTradesTable 
              trades={sideFilter === "ALL" 
                ? observedTrades 
                : observedTrades.filter(t => t.side === sideFilter)
              } 
            />
            {isLoadingMore && (
              <div className="p-4 text-center">
                <div className="animate-spin w-5 h-5 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
              </div>
            )}
            {!hasMoreObserved && observedTrades.length > 0 && (
              <div className="p-4 text-center text-slate-500 text-sm">No more trades</div>
            )}
          </>
        ) : activeTab === "pending" ? (
          <PendingIntentsTable 
            intents={sideFilter === "ALL" 
              ? pendingIntents 
              : pendingIntents.filter(i => i.side === sideFilter)
            }
            onRefresh={fetchPendingIntents}
          />
        ) : activeTab === "executed" ? (
          <>
            <ExecutedTradesTable 
              trades={sideFilter === "ALL" 
                ? executedTrades 
                : executedTrades.filter(t => t.side === sideFilter)
              } 
            />
            {isLoadingMore && (
              <div className="p-4 text-center">
                <div className="animate-spin w-5 h-5 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
              </div>
            )}
            {!hasMoreExecuted && executedTrades.length > 0 && (
              <div className="p-4 text-center text-slate-500 text-sm">No more trades</div>
            )}
          </>
        ) : (
          <>
            <SkippedTradesTable 
              trades={sideFilter === "ALL" 
                ? skippedTrades 
                : skippedTrades.filter(t => t.observedTrade?.side === sideFilter)
              } 
            />
            {isLoadingMore && (
              <div className="p-4 text-center">
                <div className="animate-spin w-5 h-5 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
              </div>
            )}
            {!hasMoreSkipped && skippedTrades.length > 0 && (
              <div className="p-4 text-center text-slate-500 text-sm">No more trades</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function ObservedTradesTable({ trades }: { trades: ObservedTrade[] }) {
  if (trades.length === 0) {
    return (
      <div className="p-8 text-center text-slate-500">
        No observed trades yet. Waiting for followed wallets to trade...
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-slate-800/50 text-slate-400">
          <tr>
            <th className="px-4 py-3 text-left">Time</th>
            <th className="px-4 py-3 text-left">Source</th>
            <th className="px-4 py-3 text-left">Market</th>
            <th className="px-4 py-3 text-left">Outcome</th>
            <th className="px-4 py-3 text-center">Side</th>
            <th className="px-4 py-3 text-right">Size</th>
            <th className="px-4 py-3 text-right">Price</th>
            <th className="px-4 py-3 text-right">Value</th>
            <th className="px-4 py-3 text-right">Est. P/L</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-700/50">
          {trades.map((trade, index) => (
            <tr key={trade.id || `obs-${index}-${trade.executedAt}`} className="hover:bg-slate-800/30">
              <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                {formatTime(trade.executedAt)}
              </td>
              <td className="px-4 py-3">
                <a
                  href={`https://polymarket.com/profile/${trade.watchedAddress?.proxyWallet || trade.watchedAddress?.address || ""}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-cyan-400 hover:text-cyan-300 hover:underline font-mono text-xs transition-colors"
                >
                  {trade.watchedAddress?.label ||
                    truncateAddress(trade.watchedAddress?.address || "")}
                </a>
              </td>
              <td className="px-4 py-3">
                {trade.marketSlug ? (
                  <a
                    href={`https://polymarket.com/event/${getEventSlug(trade.marketSlug)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block max-w-[250px] truncate text-indigo-400 hover:text-indigo-300 hover:underline transition-colors"
                    title={trade.marketQuestion || trade.marketId}
                  >
                    {trade.marketQuestion || trade.marketId}
                  </a>
                ) : (
                  <div className="max-w-[250px] truncate text-white">
                    {trade.marketQuestion || trade.marketId}
                  </div>
                )}
              </td>
              <td className="px-4 py-3">
                <span className="font-medium whitespace-nowrap text-white">
                  {trade.outcomeName || "—"}
                </span>
              </td>
              <td className="px-4 py-3 text-center">
                <span
                  className={`px-2 py-0.5 rounded text-xs font-medium ${
                    trade.side === "BUY"
                      ? "bg-emerald-500/20 text-emerald-400"
                      : trade.side === "SELL"
                      ? "bg-red-500/20 text-red-400"
                      : "bg-purple-500/20 text-purple-400"
                  }`}
                >
                  {trade.side}
                </span>
              </td>
              <td className="px-4 py-3 text-right text-white font-mono">
                {parseFloat(trade.size).toFixed(2)}
              </td>
              <td className="px-4 py-3 text-right text-white font-mono">
                ${parseFloat(trade.price).toFixed(4)}
              </td>
              <td className={`px-4 py-3 text-right font-mono ${
                trade.side === "BUY" ? "text-emerald-400" : "text-red-400"
              }`}>
                ${parseFloat(trade.totalValue).toFixed(2)}
              </td>
              <td className="px-4 py-3 text-right">
                {trade.estimatedPnl !== null ? (
                  <div
                    className={`font-mono ${
                      parseFloat(trade.estimatedPnl) >= 0
                        ? "text-emerald-400"
                        : "text-red-400"
                    }`}
                    title={
                      trade.currentPrice !== null
                        ? `Current: $${trade.currentPrice.toFixed(4)} | ${trade.pnlPercent ?? 0}%`
                        : "Price unavailable"
                    }
                  >
                    {parseFloat(trade.estimatedPnl) >= 0 ? "+" : ""}
                    ${parseFloat(trade.estimatedPnl).toFixed(2)}
                    <span className="text-xs text-slate-500 ml-1">
                      ({trade.pnlPercent !== null ? `${parseFloat(trade.pnlPercent) >= 0 ? "+" : ""}${parseFloat(trade.pnlPercent).toFixed(1)}%` : "—"})
                    </span>
                  </div>
                ) : (
                  <span className="text-slate-500">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface PendingIntent {
  id: string;
  side: string;
  scaledSize: string;
  sourcePrice: string;
  sourceSize: string;
  marketId: string;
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

import { API_URL } from "../_utils/apiUrl";

function PendingIntentsTable({ intents, onRefresh }: { intents: PendingIntent[]; onRefresh: () => void }) {
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [clearingAll, setClearingAll] = useState(false);

  const cancelIntent = async (id: string) => {
    setCancelling(id);
    try {
      await fetch(`${API_URL}/api/trades/pending/${id}`, { method: "DELETE" });
      onRefresh();
    } catch (error) {
      console.error("Failed to cancel intent:", error);
    } finally {
      setCancelling(null);
    }
  };

  const clearAll = async () => {
    if (!confirm(`Cancel all ${intents.length} pending intents?`)) return;
    setClearingAll(true);
    try {
      await fetch(`${API_URL}/api/trades/pending/clear-all`, { method: "POST" });
      onRefresh();
    } catch (error) {
      console.error("Failed to clear all:", error);
    } finally {
      setClearingAll(false);
    }
  };

  if (intents.length === 0) {
    return (
      <div className="p-8 text-center text-slate-500">
        No pending intents - all trades are being processed normally
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <div className="p-3 bg-orange-900/20 border-b border-orange-800/50 flex items-center justify-between">
        <span className="text-orange-400 text-sm">
          ⚠️ {intents.length} trade(s) stuck in pending state
        </span>
        <button
          onClick={clearAll}
          disabled={clearingAll}
          className="px-3 py-1 text-xs bg-red-600 hover:bg-red-500 disabled:bg-red-800 text-white rounded transition-colors"
        >
          {clearingAll ? "Clearing..." : "Clear All"}
        </button>
      </div>
      <table className="w-full text-sm">
        <thead className="bg-slate-800/50 text-slate-400">
          <tr>
            <th className="px-4 py-3 text-left">Time</th>
            <th className="px-4 py-3 text-left">Source</th>
            <th className="px-4 py-3 text-left">Market</th>
            <th className="px-4 py-3 text-left">Outcome</th>
            <th className="px-4 py-3 text-center">Side</th>
            <th className="px-4 py-3 text-right">Orig Size</th>
            <th className="px-4 py-3 text-right">Scaled Size</th>
            <th className="px-4 py-3 text-right">Price</th>
            <th className="px-4 py-3 text-left">Age</th>
            <th className="px-4 py-3 text-center">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-700/50">
          {intents.map((intent) => {
            const ageMs = Date.now() - new Date(intent.createdAt).getTime();
            const ageMinutes = Math.floor(ageMs / 60000);
            const ageSeconds = Math.floor((ageMs % 60000) / 1000);
            
            return (
              <tr key={intent.id} className="hover:bg-slate-800/30 bg-orange-900/10">
                <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                  {formatTime(intent.createdAt)}
                </td>
                <td className="px-4 py-3">
                  <a
                    href={`https://polymarket.com/profile/${intent.watchedAddress?.proxyWallet || intent.watchedAddress?.address || ""}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-cyan-400 hover:text-cyan-300 hover:underline font-mono text-xs transition-colors"
                  >
                    {intent.watchedAddress?.label ||
                      truncateAddress(intent.watchedAddress?.address || "")}
                  </a>
                </td>
                <td className="px-4 py-3">
                  <div className="max-w-[200px] truncate text-white">
                    {intent.observedTrade?.marketQuestion || intent.marketId.substring(0, 20) + "..."}
                  </div>
                </td>
                <td className="px-4 py-3">
                  <span className="text-white">
                    {intent.observedTrade?.outcomeName || "—"}
                  </span>
                </td>
                <td className="px-4 py-3 text-center">
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-medium ${
                      intent.side === "BUY"
                        ? "bg-emerald-500/20 text-emerald-400"
                        : intent.side === "SELL"
                        ? "bg-red-500/20 text-red-400"
                        : "bg-purple-500/20 text-purple-400"
                    }`}
                  >
                    {intent.side}
                  </span>
                </td>
                <td className="px-4 py-3 text-right text-slate-400 font-mono">
                  {parseFloat(intent.sourceSize).toFixed(2)}
                </td>
                <td className="px-4 py-3 text-right text-orange-400 font-mono font-medium">
                  {parseFloat(intent.scaledSize).toFixed(2)}
                </td>
                <td className="px-4 py-3 text-right text-white font-mono">
                  ${parseFloat(intent.sourcePrice).toFixed(2)}
                </td>
                <td className="px-4 py-3 text-left">
                  <span className={`text-xs font-medium ${ageMinutes > 5 ? 'text-red-400' : ageMinutes > 1 ? 'text-orange-400' : 'text-slate-400'}`}>
                    {ageMinutes > 0 ? `${ageMinutes}m ${ageSeconds}s` : `${ageSeconds}s`}
                  </span>
                </td>
                <td className="px-4 py-3 text-center">
                  <button
                    onClick={() => cancelIntent(intent.id)}
                    disabled={cancelling === intent.id}
                    className="px-2 py-1 text-xs bg-slate-700 hover:bg-slate-600 disabled:bg-slate-800 text-slate-300 rounded transition-colors"
                  >
                    {cancelling === intent.id ? "..." : "Cancel"}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ExecutedTradesTable({ trades }: { trades: ExecutedTrade[] }) {
  if (trades.length === 0) {
    return (
      <div className="p-8 text-center text-slate-500">
        No executed trades yet
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[1100px] text-sm">
        <thead className="bg-slate-800/50 text-slate-400">
          <tr>
            <th className="px-3 py-2 text-left text-xs">Time</th>
            <th className="px-3 py-2 text-left text-xs">Source</th>
            <th className="px-3 py-2 text-left text-xs">Market</th>
            <th className="px-3 py-2 text-left text-xs">Outcome</th>
            <th className="px-3 py-2 text-left text-xs">Trigger</th>
            <th className="px-2 py-2 text-center text-xs">Side</th>
            <th className="px-2 py-2 text-right text-xs">Size</th>
            <th className="px-2 py-2 text-right text-xs">Price</th>
            <th className="px-2 py-2 text-right text-xs">Cost</th>
            <th className="px-2 py-2 text-right text-xs whitespace-nowrap">P/L</th>
            <th className="px-2 py-2 text-right text-xs">Slip</th>
            <th className="px-2 py-2 text-right text-xs">Latency</th>
            <th className="px-2 py-2 text-right text-xs whitespace-nowrap">Signal→Fill</th>
            <th className="px-2 py-2 text-center text-xs">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-700/50">
          {trades.map((trade, index) => (
            <tr
              key={
                trade.executionIntentId ||
                trade.id ||
                `${trade.orderId || "no-order"}-${trade.executedAt || "no-time"}-${index}`
              }
              className="hover:bg-slate-800/30"
            >
              <td className="px-3 py-2 text-slate-400 whitespace-nowrap text-xs">
                {formatTime(trade.executedAt)}
              </td>
              <td className="px-3 py-2">
                <a
                  href={`https://polymarket.com/profile/${trade.watchedAddress?.proxyWallet || trade.watchedAddress?.address || ""}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-cyan-400 hover:text-cyan-300 hover:underline font-mono text-xs transition-colors"
                >
                  {trade.watchedAddress?.label ||
                    truncateAddress(trade.watchedAddress?.address || "")}
                </a>
              </td>
              <td className="px-3 py-2">
                {(trade.market?.eventSlug || trade.market?.marketSlug) ? (
                  <a
                    href={`https://polymarket.com/event/${getEventSlug(trade.market.eventSlug || trade.market.marketSlug)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block max-w-[200px] truncate text-indigo-400 hover:text-indigo-300 hover:underline transition-colors text-xs"
                    title={trade.market?.marketQuestion || trade.marketId}
                  >
                    {trade.market?.marketQuestion || trade.marketId}
                  </a>
                ) : (
                  <div className="max-w-[200px] truncate text-white text-xs">
                    {trade.market?.marketQuestion || trade.marketId}
                  </div>
                )}
              </td>
              <td className="px-3 py-2">
                <span className="font-medium whitespace-nowrap text-white text-xs">
                  {trade.market?.outcomeName || "—"}
                </span>
              </td>
              <td className="px-3 py-2">
                {trade.observedTradeId ? (
                  <Link
                    href={`/copybot/observed/${trade.observedTradeId}`}
                    className="text-indigo-400 hover:text-indigo-300 hover:underline text-xs"
                  >
                    View signal
                  </Link>
                ) : (
                  <span className="text-slate-500 text-xs">—</span>
                )}
              </td>
              <td className="px-2 py-2 text-center">
                <span
                  className={`px-1.5 py-0.5 rounded text-xs font-medium ${
                    trade.side === "BUY"
                      ? "bg-emerald-500/20 text-emerald-400"
                      : trade.side === "SELL"
                      ? "bg-red-500/20 text-red-400"
                      : "bg-purple-500/20 text-purple-400"
                  }`}
                >
                  {trade.side}
                </span>
              </td>
              <td className="px-2 py-2 text-right text-white font-mono text-xs">
                {parseFloat(trade.executedSize || trade.requestedSize).toFixed(2)}
              </td>
              <td className="px-2 py-2 text-right text-white font-mono text-xs">
                ${parseFloat(trade.executedPrice || trade.requestedPrice).toFixed(2)}
              </td>
              <td className="px-2 py-2 text-right text-cyan-400 font-mono text-xs">
                ${(parseFloat(trade.executedSize || trade.requestedSize) * parseFloat(trade.executedPrice || trade.requestedPrice)).toFixed(2)}
              </td>
              <td className="px-2 py-2 text-right">
                {(trade.side === "SELL" || trade.side === "REDEEM") &&
                trade.realizedPnl !== null &&
                trade.realizedPnl !== undefined ? (
                  <div className="flex flex-col items-end gap-0.5">
                    <span
                      className={`font-mono text-xs font-semibold ${
                        parseFloat(trade.realizedPnl) >= 0
                          ? "text-emerald-400"
                          : "text-red-400"
                      }`}
                    >
                      {parseFloat(trade.realizedPnl) >= 0 ? "+" : ""}
                      ${parseFloat(trade.realizedPnl).toFixed(2)}
                    </span>
                    {trade.position?.averageEntryPrice ? (
                      <span className="text-[11px] text-slate-500">
                        entry ${parseFloat(trade.position.averageEntryPrice).toFixed(2)}
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <span className="text-slate-500 text-xs">—</span>
                )}
              </td>
              <td className="px-2 py-2 text-right">
                {trade.slippage ? (
                  <span
                    className={`font-mono text-xs ${
                      parseFloat(trade.slippage) > 1
                        ? "text-red-400"
                        : "text-slate-400"
                    }`}
                  >
                    {parseFloat(trade.slippage).toFixed(1)}%
                  </span>
                ) : (
                  <span className="text-slate-500 text-xs">—</span>
                )}
              </td>
              <td className="px-2 py-2 text-right text-slate-400 font-mono text-xs">
                {trade.executionLatencyMs
                  ? `${trade.executionLatencyMs}ms`
                  : "—"}
              </td>
              <td className="px-2 py-2 text-right text-slate-400 font-mono text-xs">
                {trade.signalLatencyMs != null ? `${trade.signalLatencyMs}ms` : "—"}
              </td>
              <td className="px-2 py-2 text-center">
                <span
                  className={`px-1.5 py-0.5 rounded text-xs ${
                    trade.status === "filled"
                      ? "bg-emerald-500/20 text-emerald-400"
                      : trade.status === "partial"
                      ? "bg-amber-500/20 text-amber-400"
                      : "bg-red-500/20 text-red-400"
                  }`}
                >
                  {trade.status}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SkippedTradesTable({ trades }: { trades: SkippedTrade[] }) {
  if (trades.length === 0) {
    return (
      <div className="p-8 text-center text-slate-500">No skipped trades</div>
    );
  }

  const getReasonColor = (reason: string) => {
    const colors: Record<string, string> = {
      PRICE_MOVED_UNFAVORABLY: "text-amber-400",
      KILL_SWITCH_ACTIVE: "text-red-400",
      EXECUTION_DISABLED: "text-slate-400",
      ADDRESS_DISABLED: "text-slate-400",
      RATE_LIMIT_EXCEEDED: "text-orange-400",
      MAX_EXPOSURE_REACHED: "text-purple-400",
      MAX_POSITIONS_REACHED: "text-purple-400",
      DUPLICATE_TRADE: "text-blue-400",
    };
    return colors[reason] || "text-slate-400";
  };

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="bg-slate-800/50 text-slate-400">
          <tr>
            <th className="px-4 py-3 text-left">Time</th>
            <th className="px-4 py-3 text-left">Source</th>
            <th className="px-4 py-3 text-left">Market</th>
            <th className="px-4 py-3 text-left">Outcome</th>
            <th className="px-4 py-3 text-center">Side</th>
            <th className="px-4 py-3 text-right">Size</th>
            <th className="px-4 py-3 text-left">Reason</th>
            <th className="px-4 py-3 text-right">Attempt Delay</th>
            <th className="px-4 py-3 text-right">Price Deviation</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-700/50">
          {trades.map((trade, index) => (
            <tr key={trade.id || `skip-${index}-${trade.createdAt}`} className="hover:bg-slate-800/30">
              <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                {formatTime(trade.createdAt)}
              </td>
              <td className="px-4 py-3">
                <a
                  href={`https://polymarket.com/profile/${trade.watchedAddress?.proxyWallet || trade.watchedAddress?.address || ""}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-cyan-400 hover:text-cyan-300 hover:underline font-mono text-xs transition-colors"
                >
                  {trade.watchedAddress?.label ||
                    truncateAddress(trade.watchedAddress?.address || "")}
                </a>
              </td>
              <td className="px-4 py-3">
                {trade.observedTrade?.marketSlug ? (
                  <a
                    href={`https://polymarket.com/event/${getEventSlug(trade.observedTrade.marketSlug)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block max-w-[250px] truncate text-indigo-400 hover:text-indigo-300 hover:underline transition-colors"
                    title={trade.observedTrade?.marketQuestion || trade.observedTrade?.marketId}
                  >
                    {trade.observedTrade?.marketQuestion || trade.observedTrade?.marketId}
                  </a>
                ) : (
                  <div className="max-w-[250px] truncate text-white">
                    {trade.observedTrade?.marketQuestion || trade.observedTrade?.marketId || "—"}
                  </div>
                )}
              </td>
              <td className="px-4 py-3">
                <span className="font-medium whitespace-nowrap text-white">
                  {trade.observedTrade?.outcomeName || "—"}
                </span>
              </td>
              <td className="px-4 py-3 text-center">
                <span
                  className={`px-2 py-0.5 rounded text-xs font-medium ${
                    trade.observedTrade?.side === "BUY"
                      ? "bg-emerald-500/20 text-emerald-400"
                      : "bg-red-500/20 text-red-400"
                  }`}
                >
                  {trade.observedTrade?.side || "—"}
                </span>
              </td>
              <td className="px-4 py-3 text-right text-white font-mono">
                {trade.observedTrade?.size
                  ? parseFloat(trade.observedTrade.size).toFixed(4)
                  : "—"}
              </td>
              <td className="px-4 py-3">
                <span className={`text-xs ${getReasonColor(trade.reason)}`}>
                  {trade.reason.replace(/_/g, " ")}
                </span>
              </td>
              <td className="px-4 py-3 text-right font-mono">
                {trade.attemptDelayMs != null ? (
                  <span className={
                    trade.attemptDelayMs > 30000 ? "text-red-400" :
                    trade.attemptDelayMs > 10000 ? "text-amber-400" :
                    "text-emerald-400"
                  }>
                    {trade.attemptDelayMs >= 1000 
                      ? `${(trade.attemptDelayMs / 1000).toFixed(1)}s`
                      : `${trade.attemptDelayMs}ms`
                    }
                  </span>
                ) : (
                  <span className="text-slate-500">—</span>
                )}
              </td>
              <td className="px-4 py-3 text-right">
                {trade.priceDeviation ? (
                  <div 
                    className="text-right"
                    title={`Source: $${parseFloat(trade.sourcePrice || "0").toFixed(2)} → Current: $${parseFloat(trade.currentPrice || "0").toFixed(2)} (Threshold: ${parseFloat(trade.thresholdAtTime || "2").toFixed(1)}%)`}
                  >
                    <span className="text-amber-400 font-mono font-medium">
                      +{parseFloat(trade.priceDeviation).toFixed(1)}%
                    </span>
                    <div className="text-xs text-slate-500">
                      ${parseFloat(trade.sourcePrice || "0").toFixed(2)} → ${parseFloat(trade.currentPrice || "0").toFixed(2)}
                    </div>
                  </div>
                ) : (
                  <span className="text-slate-500">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatTime(dateStr: string | null): string {
  if (!dateStr) return "—";
  const date = new Date(dateStr);
  return date.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function truncateAddress(address: string): string {
  if (!address || address.length <= 12) return address || "";
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

