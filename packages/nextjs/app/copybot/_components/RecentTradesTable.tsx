"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ObservedTrade, useCopyBotStore } from "../_store";
import { API_URL } from "../_utils/apiUrl";

type StatusFilter = "all" | "pending" | "executed" | "skipped" | "failed" | "cancelled";
type SideFilter = "ALL" | "BUY" | "SELL" | "REDEEM";

// Helper to extract parent event slug from outcome-specific slugs
function getEventSlug(slug: string): string {
  const dateMatch = slug.match(/^(.+-\d{4}-\d{2}-\d{2})/);
  if (dateMatch) {
    return dateMatch[1];
  }
  return slug;
}

export function RecentTradesTable() {
  const {
    observedTrades,
    fetchObservedTrades,
    loadMoreObserved,
    resetTradesPagination,
    isLoadingTrades,
    isLoadingMore,
    hasMoreObserved,
    selectedAddressId,
  } = useCopyBotStore();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sideFilter, setSideFilter] = useState<SideFilter>("ALL");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  // Refresh trades
  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await fetchObservedTrades(1, selectedAddressId || undefined);
    } finally {
      setIsRefreshing(false);
    }
  }, [selectedAddressId, fetchObservedTrades]);

  // Handle scroll for infinite loading
  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || isLoadingMore) return;

    const { scrollTop, scrollHeight, clientHeight } = container;
    const nearBottom = scrollTop + clientHeight >= scrollHeight - 100;

    if (nearBottom) {
      loadMoreObserved();
    }
  }, [isLoadingMore, loadMoreObserved]);

  // Reset pagination when filters change
  useEffect(() => {
    resetTradesPagination();
  }, [statusFilter, selectedAddressId, resetTradesPagination]);

  useEffect(() => {
    fetchObservedTrades(1, selectedAddressId || undefined);

    // Auto-refresh every 10 seconds
    const interval = setInterval(() => {
      fetchObservedTrades(1, selectedAddressId || undefined);
    }, 10000);

    return () => clearInterval(interval);
  }, [selectedAddressId, fetchObservedTrades]);

  // Filter trades based on status and side
  const filteredTrades = observedTrades.filter(trade => {
    // Status filter
    if (statusFilter !== "all") {
      if (statusFilter === "pending" && trade.executionStatus !== "pending") return false;
      if (statusFilter === "executed" && trade.executionStatus !== "executed") return false;
      if (statusFilter === "skipped" && trade.executionStatus !== "skipped") return false;
      if (statusFilter === "failed" && trade.executionStatus !== "failed") return false;
      if (statusFilter === "cancelled" && trade.executionStatus !== "cancelled") return false;
    }
    // Side filter
    if (sideFilter !== "ALL" && trade.side !== sideFilter) return false;
    return true;
  });

  // Count by status for badges
  const pendingCount = observedTrades.filter(t => t.executionStatus === "pending").length;
  const executedCount = observedTrades.filter(t => t.executionStatus === "executed").length;
  const skippedCount = observedTrades.filter(t => t.executionStatus === "skipped").length;
  const failedCount = observedTrades.filter(t => t.executionStatus === "failed").length;
  const cancelledCount = observedTrades.filter(t => t.executionStatus === "cancelled").length;

  return (
    <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl h-[calc(100vh-280px)] min-h-[400px] max-h-[800px] flex flex-col">
      <div className="p-4 border-b border-slate-700/50 shrink-0">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-3 shrink-0">
            <h2 className="text-lg font-semibold text-white">Trade Feed</h2>
            <button
              onClick={handleRefresh}
              disabled={isRefreshing}
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 transition-colors"
              title="Refresh trades"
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
              {(["ALL", "BUY", "SELL", "REDEEM"] as SideFilter[]).map(side => (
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
                onClick={() => setStatusFilter("all")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  statusFilter === "all" ? "bg-slate-600 text-white" : "text-slate-400 hover:text-white"
                }`}
              >
                All
              </button>
              <button
                onClick={() => setStatusFilter("pending")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  statusFilter === "pending"
                    ? "bg-orange-600 text-white"
                    : pendingCount > 0
                      ? "text-orange-400 hover:text-orange-300"
                      : "text-slate-400 hover:text-white"
                }`}
              >
                Pending {pendingCount > 0 && `(${pendingCount})`}
              </button>
              <button
                onClick={() => setStatusFilter("executed")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  statusFilter === "executed" ? "bg-emerald-600 text-white" : "text-slate-400 hover:text-white"
                }`}
              >
                Executed {executedCount > 0 && `(${executedCount})`}
              </button>
              <button
                onClick={() => setStatusFilter("skipped")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  statusFilter === "skipped" ? "bg-amber-600 text-white" : "text-slate-400 hover:text-white"
                }`}
              >
                Skipped {skippedCount > 0 && `(${skippedCount})`}
              </button>
              <button
                onClick={() => setStatusFilter("failed")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  statusFilter === "failed"
                    ? "bg-red-600 text-white"
                    : failedCount > 0
                      ? "text-red-400 hover:text-red-300"
                      : "text-slate-400 hover:text-white"
                }`}
              >
                Failed {failedCount > 0 && `(${failedCount})`}
              </button>
              <button
                onClick={() => setStatusFilter("cancelled")}
                className={`px-2 py-1 text-xs rounded-md transition-colors ${
                  statusFilter === "cancelled"
                    ? "bg-slate-600 text-white"
                    : cancelledCount > 0
                      ? "text-slate-300 hover:text-slate-200"
                      : "text-slate-400 hover:text-white"
                }`}
              >
                Cancelled {cancelledCount > 0 && `(${cancelledCount})`}
              </button>
            </div>
          </div>
        </div>
        {selectedAddressId && <div className="mt-2 text-sm text-indigo-400">Filtered by selected address</div>}
      </div>

      {/* Horizontal scroll bar - top */}
      <div
        className="overflow-x-scroll overflow-y-hidden trade-table-scroll shrink-0 border-b border-slate-700/50"
        style={{ height: "18px" }}
        onScroll={e => {
          const target = e.target as HTMLDivElement;
          if (scrollContainerRef.current) {
            scrollContainerRef.current.scrollLeft = target.scrollLeft;
          }
        }}
      >
        <div style={{ width: "2000px", height: "1px" }} />
      </div>

      {/* Table content with vertical scroll only */}
      <div
        ref={scrollContainerRef}
        onScroll={e => {
          handleScroll();
          // Sync horizontal scroll with top scrollbar
          const target = e.target as HTMLDivElement;
          const topScroll = target.previousElementSibling as HTMLDivElement;
          if (topScroll) {
            topScroll.scrollLeft = target.scrollLeft;
          }
        }}
        className="flex-1 overflow-y-scroll overflow-x-auto min-w-0 hide-horizontal-scrollbar"
      >
        {isLoadingTrades && observedTrades.length === 0 ? (
          <div className="p-8 text-center">
            <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
          </div>
        ) : (
          <>
            <UnifiedTradesTable trades={filteredTrades} statusFilter={statusFilter} isRefreshing={isLoadingTrades} />
            {isLoadingMore && (
              <div className="p-4 text-center">
                <div className="animate-spin w-5 h-5 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
              </div>
            )}
            {!hasMoreObserved && observedTrades.length > 0 && (
              <div className="p-4 text-center text-slate-500 text-sm">No more trades</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function UnifiedTradesTable({
  trades,
  statusFilter,
  isRefreshing = false,
}: {
  trades: ObservedTrade[];
  statusFilter: StatusFilter;
  isRefreshing?: boolean;
}) {
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  if (trades.length === 0) {
    return (
      <div className="p-8 text-center text-slate-500">
        {statusFilter === "all"
          ? "No observed trades yet. Waiting for followed wallets to trade..."
          : statusFilter === "pending"
            ? "No pending trades"
            : statusFilter === "executed"
              ? "No executed trades yet"
              : statusFilter === "failed"
                ? "No failed trades"
                : statusFilter === "cancelled"
                  ? "No cancelled trades"
                  : "No skipped trades"}
      </div>
    );
  }

  const formatDelay = (ms: number | null) => {
    if (ms === null) return "—";
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
    return `${(ms / 60000).toFixed(1)}m`;
  };

  const getDelayColor = (ms: number | null) => {
    if (ms === null) return "text-slate-500";
    if (ms < 5000) return "text-emerald-400";
    if (ms < 15000) return "text-amber-400";
    return "text-red-400";
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "executed":
        return "bg-emerald-500/20 text-emerald-400";
      case "skipped":
        return "bg-amber-500/20 text-amber-400";
      case "pending":
        return "bg-orange-500/20 text-orange-400";
      case "failed":
        return "bg-red-500/20 text-red-400";
      case "cancelled":
        return "bg-slate-500/20 text-slate-300";
      default:
        return "bg-slate-500/20 text-slate-400";
    }
  };

  const formatSkipReason = (reason: string | null) => {
    if (!reason) return "—";
    return reason.replace(/_/g, " ").toLowerCase();
  };

  const cancelPendingIntent = async (tradeId: string) => {
    setCancellingId(tradeId);
    try {
      // We need the intent ID, but we have the observed trade ID
      // The API needs to support cancelling by observed trade ID or we need to store the intent ID
      await fetch(`${API_URL}/api/trades/pending/by-observed/${tradeId}`, { method: "DELETE" });
    } catch (error) {
      console.error("Failed to cancel:", error);
    } finally {
      setCancellingId(null);
    }
  };

  // Calculate pending age
  const getPendingAge = (intentCreatedAt: string | null) => {
    if (!intentCreatedAt) return null;
    return Date.now() - new Date(intentCreatedAt).getTime();
  };

  return (
    <div
      className={`inline-block min-w-full transition-opacity duration-200 ${isRefreshing ? "opacity-60" : "opacity-100"}`}
    >
      <table className="min-w-[2000px] text-sm">
        <thead className="bg-slate-900 text-slate-400 sticky top-0 z-10">
          <tr>
            {/* Basic Info */}
            <th className="px-2 py-2 text-left text-xs">Time</th>
            <th className="px-2 py-2 text-left text-xs">Source</th>
            <th className="px-2 py-2 text-left text-xs">Market</th>
            <th className="px-2 py-2 text-left text-xs">Outcome</th>
            <th className="px-2 py-2 text-center text-xs">Side</th>
            {/* Whale Info */}
            <th className="px-2 py-2 text-right text-xs" title="Whale's trade size">
              Whale Size
            </th>
            <th className="px-2 py-2 text-right text-xs" title="Whale's execution price">
              Whale $
            </th>
            <th className="px-2 py-2 text-right text-xs" title="Whale's total cost (size × price)">
              Whale Cost
            </th>
            {/* Detection */}
            <th className="px-2 py-2 text-right text-xs" title="Market price when we detected">
              @ Detect
            </th>
            <th className="px-2 py-2 text-right text-xs" title="Time from whale trade to detection">
              Detect Δt
            </th>
            {/* Status */}
            <th className="px-2 py-2 text-center text-xs">Status</th>
            {/* Our Execution */}
            <th className="px-2 py-2 text-right text-xs" title="Our trade size">
              Our Size
            </th>
            <th className="px-2 py-2 text-right text-xs" title="Our execution price">
              Our $
            </th>
            <th className="px-2 py-2 text-right text-xs" title="% diff from whale's price">
              Δ Whale
            </th>
            <th
              className="px-2 py-2 text-right text-xs"
              title="BUY: amount spent | SELL: proceeds received (not original cost)"
            >
              Trade $
            </th>
            <th className="px-2 py-2 text-right text-xs" title="Realized P/L = proceeds - original cost (sells only)">
              P/L
            </th>
            {/* Skip Info */}
            <th className="px-2 py-2 text-left text-xs">Skip Reason</th>
            {/* Timing */}
            <th className="px-2 py-2 text-right text-xs" title="Time to execute/skip">
              Exec Δt
            </th>
            {/* Actions */}
            <th className="px-2 py-2 text-center text-xs">Action</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-700/50">
          {trades.map((trade, index) => {
            const pendingAge = trade.executionStatus === "pending" ? getPendingAge(trade.intentCreatedAt) : null;
            const pendingAgeMinutes = pendingAge ? Math.floor(pendingAge / 60000) : 0;
            const pendingAgeSeconds = pendingAge ? Math.floor((pendingAge % 60000) / 1000) : 0;

            return (
              <tr
                key={trade.id || `trade-${index}-${trade.executedAt}`}
                className={`hover:bg-slate-800/30 ${trade.executionStatus === "pending" ? "bg-orange-900/10" : ""}`}
              >
                {/* Time */}
                <td className="px-2 py-2 text-slate-400 whitespace-nowrap text-xs">{formatTime(trade.executedAt)}</td>
                {/* Source */}
                <td className="px-2 py-2">
                  <a
                    href={`https://polymarket.com/profile/${trade.watchedAddress?.proxyWallet || trade.watchedAddress?.address || ""}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-cyan-400 hover:text-cyan-300 hover:underline font-mono text-xs transition-colors"
                  >
                    {trade.watchedAddress?.label || truncateAddress(trade.watchedAddress?.address || "")}
                  </a>
                </td>
                {/* Market */}
                <td className="px-2 py-2">
                  {trade.marketSlug ? (
                    <a
                      href={`https://polymarket.com/event/${getEventSlug(trade.marketSlug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block max-w-[150px] truncate text-indigo-400 hover:text-indigo-300 hover:underline transition-colors text-xs"
                      title={trade.marketQuestion || trade.marketId}
                    >
                      {trade.marketQuestion || trade.marketId}
                    </a>
                  ) : (
                    <div className="max-w-[150px] truncate text-white text-xs">
                      {trade.marketQuestion || trade.marketId}
                    </div>
                  )}
                </td>
                {/* Outcome */}
                <td className="px-2 py-2">
                  <span className="font-medium whitespace-nowrap text-white text-xs">{trade.outcomeName || "—"}</span>
                </td>
                {/* Side */}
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
                {/* Whale Size */}
                <td className="px-2 py-2 text-right text-white font-mono text-xs">
                  {parseFloat(trade.size).toFixed(2)}
                </td>
                {/* Whale $ */}
                <td className="px-2 py-2 text-right text-white font-mono text-xs">
                  ${parseFloat(trade.price).toFixed(2)}
                </td>
                {/* Whale Cost */}
                <td className="px-2 py-2 text-right text-cyan-400 font-mono text-xs">
                  ${(parseFloat(trade.size) * parseFloat(trade.price)).toFixed(2)}
                </td>
                {/* @ Detect - use priceAtDetection or skipCurrentPrice for skipped trades */}
                <td className="px-2 py-2 text-right font-mono text-xs">
                  {trade.priceAtDetection !== null ? (
                    <span className="text-slate-400">${trade.priceAtDetection.toFixed(2)}</span>
                  ) : trade.skipCurrentPrice !== null ? (
                    <span className="text-slate-400">${trade.skipCurrentPrice.toFixed(2)}</span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                {/* Detect Δt */}
                <td className={`px-2 py-2 text-right font-mono text-xs ${getDelayColor(trade.detectionDelayMs)}`}>
                  {formatDelay(trade.detectionDelayMs)}
                </td>
                {/* Status */}
                <td className="px-2 py-2 text-center">
                  <span
                    className={`px-1.5 py-0.5 rounded text-xs font-medium ${getStatusBadge(trade.executionStatus)}`}
                  >
                    {trade.executionStatus === "no_action" ? "—" : trade.executionStatus}
                  </span>
                </td>
                {/* Our Size */}
                <td className="px-2 py-2 text-right font-mono text-xs">
                  {trade.executionStatus === "executed" && trade.ourExecutedSize !== null ? (
                    trade.ourRequestedSize !== null &&
                    trade.ourRequestedSize > 0 &&
                    Math.abs(trade.ourExecutedSize - trade.ourRequestedSize) > 0.01 ? (
                      <span
                        className="text-amber-400"
                        title={`Partial fill: ${trade.ourExecutedSize.toFixed(2)} of ${trade.ourRequestedSize.toFixed(2)} requested`}
                      >
                        {trade.ourExecutedSize.toFixed(2)}/{trade.ourRequestedSize.toFixed(2)}{" "}
                        <span className="text-amber-500">
                          ({Math.round((trade.ourExecutedSize / trade.ourRequestedSize) * 100)}%)
                        </span>
                      </span>
                    ) : (
                      <span className="text-emerald-400">{trade.ourExecutedSize.toFixed(2)}</span>
                    )
                  ) : trade.executionStatus === "pending" && trade.scaledSize !== null ? (
                    <span className="text-orange-400">{trade.scaledSize.toFixed(2)}</span>
                  ) : trade.executionStatus === "failed" && trade.scaledSize !== null ? (
                    <span className="text-red-400">{trade.scaledSize.toFixed(2)}</span>
                  ) : trade.executionStatus === "cancelled" && trade.scaledSize !== null ? (
                    <span className="text-slate-300">{trade.scaledSize.toFixed(2)}</span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                {/* Our $ */}
                <td className="px-2 py-2 text-right font-mono text-xs">
                  {trade.executionStatus === "executed" && trade.ourExecutedPrice !== null ? (
                    <span className="text-emerald-400">${trade.ourExecutedPrice.toFixed(2)}</span>
                  ) : (trade.executionStatus === "failed" || trade.executionStatus === "cancelled") &&
                    trade.priceAtDetection !== null ? (
                    <span className={trade.executionStatus === "failed" ? "text-red-400" : "text-slate-300"}>
                      ${trade.priceAtDetection.toFixed(2)}
                    </span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                {/* Δ Whale */}
                <td className="px-2 py-2 text-right font-mono text-xs">
                  {trade.executionStatus === "executed" && trade.whalePriceDiffPct !== null ? (
                    <span
                      className={
                        trade.side === "BUY"
                          ? trade.whalePriceDiffPct > 2
                            ? "text-red-400"
                            : trade.whalePriceDiffPct > 0.5
                              ? "text-amber-400"
                              : trade.whalePriceDiffPct < -0.5
                                ? "text-emerald-400"
                                : "text-slate-400"
                          : trade.whalePriceDiffPct < -2
                            ? "text-red-400"
                            : trade.whalePriceDiffPct < -0.5
                              ? "text-amber-400"
                              : trade.whalePriceDiffPct > 0.5
                                ? "text-emerald-400"
                                : "text-slate-400"
                      }
                    >
                      {trade.whalePriceDiffPct >= 0 ? "+" : ""}
                      {trade.whalePriceDiffPct.toFixed(1)}%
                    </span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                {/* Cost (BUY) / Proceeds (SELL) */}
                <td className="px-2 py-2 text-right font-mono text-xs">
                  {trade.executionStatus === "executed" && trade.totalCost !== null ? (
                    <span className={trade.side === "BUY" ? "text-cyan-400" : "text-emerald-400"}>
                      ${trade.totalCost.toFixed(2)}
                    </span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                {/* P/L */}
                <td className="px-2 py-2 text-right font-mono text-xs">
                  {trade.executionStatus === "executed" &&
                  (trade.side === "SELL" || trade.side === "REDEEM") &&
                  trade.realizedPnl !== null ? (
                    <span className={trade.realizedPnl >= 0 ? "text-emerald-400" : "text-red-400"}>
                      {trade.realizedPnl >= 0 ? "+" : ""}${trade.realizedPnl.toFixed(2)}
                    </span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                {/* Skip Reason */}
                <td className="px-2 py-2 text-left">
                  {trade.executionStatus === "skipped" && trade.skipReason ? (
                    <span
                      className="text-xs text-amber-400/80 max-w-[140px] truncate block"
                      title={`${trade.skipReason}${trade.skipPriceDeviation ? ` (${trade.skipPriceDeviation.toFixed(1)}% deviation)` : ""}`}
                    >
                      {trade.skipReason === "PRICE_MOVED_UNFAVORABLY" && trade.skipPriceDeviation !== null
                        ? `price moved (${trade.skipPriceDeviation.toFixed(1)}%)`
                        : formatSkipReason(trade.skipReason)}
                    </span>
                  ) : (
                    <span className="text-slate-500 text-xs">—</span>
                  )}
                </td>
                {/* Exec Δt - only show for pending (age) and executed (latency) */}
                <td className="px-2 py-2 text-right font-mono text-xs">
                  {trade.executionStatus === "pending" && pendingAge !== null ? (
                    <span
                      className={`${pendingAgeMinutes > 5 ? "text-red-400" : pendingAgeMinutes > 1 ? "text-orange-400" : "text-slate-400"}`}
                    >
                      {pendingAgeMinutes > 0 ? `${pendingAgeMinutes}m ${pendingAgeSeconds}s` : `${pendingAgeSeconds}s`}
                    </span>
                  ) : trade.executionStatus === "executed" && trade.executionLatencyMs !== null ? (
                    <span className={getDelayColor(trade.executionLatencyMs)}>
                      {formatDelay(trade.executionLatencyMs)}
                    </span>
                  ) : trade.executionStatus === "executed" && trade.executionDelayMs !== null ? (
                    <span className={getDelayColor(trade.executionDelayMs)}>{formatDelay(trade.executionDelayMs)}</span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                {/* Action */}
                <td className="px-2 py-2 text-center">
                  {trade.executionStatus === "pending" ? (
                    <button
                      onClick={() => cancelPendingIntent(trade.id)}
                      disabled={cancellingId === trade.id}
                      className="px-2 py-1 text-xs bg-slate-700 hover:bg-slate-600 disabled:bg-slate-800 text-slate-300 rounded transition-colors"
                    >
                      {cancellingId === trade.id ? "..." : "Cancel"}
                    </button>
                  ) : (
                    <span className="text-slate-500 text-xs">—</span>
                  )}
                </td>
              </tr>
            );
          })}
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
