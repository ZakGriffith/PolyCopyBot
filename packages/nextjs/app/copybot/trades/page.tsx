"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

import { API_URL } from "../_utils/apiUrl";

interface TradeStats {
  executed: {
    lastHour: number;
    lastDay: number;
    total: number;
  };
  skipped: {
    lastHour: number;
    lastDay: number;
  };
  performance: {
    avgLatencyMs: string;
    avgSlippagePct: string;
  };
}

interface ExecutedTrade {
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
  status: string;
  executionLatencyMs: number | null;
  signalLatencyMs?: number | null;
  totalDelayMs?: number | null;
  whaleTradeAt?: string | null;
  executedAt: string | null;
  createdAt: string;
  source?: "stream" | "poll";
  watchedAddress?: {
    id: string;
    address: string;
    label: string | null;
  };
  market?: {
    marketSlug: string | null;
    marketQuestion: string | null;
    outcomeName: string | null;
  };
}

export default function TradesPage() {
  const [stats, setStats] = useState<TradeStats | null>(null);
  const [trades, setTrades] = useState<ExecutedTrade[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  const fetchStats = async () => {
    try {
      const res = await fetch(`${API_URL}/api/trades/stats`);
      const data = await res.json();
      if (data.success) {
        setStats(data.data);
      }
    } catch (error) {
      console.error("Failed to fetch stats:", error);
    }
  };

  const fetchTrades = async (pageNum: number) => {
    setIsLoading(true);
    try {
      const res = await fetch(
        `${API_URL}/api/trades/executed?page=${pageNum}&limit=50`
      );
      const data = await res.json();
      if (data.success) {
        setTrades(data.data);
        setTotalPages(Math.ceil(data.pagination.total / data.pagination.limit));
      }
    } catch (error) {
      console.error("Failed to fetch trades:", error);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchStats();
    fetchTrades(page);
  }, [page]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900">
      <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0icmdiYSgyNTUsMjU1LDI1NSwwLjAzKSIgc3Ryb2tlLXdpZHRoPSIxIi8+PC9wYXR0ZXJuPjwvZGVmcz48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSJ1cmwoI2dyaWQpIi8+PC9zdmc+')] opacity-50" />

      <div className="relative max-w-7xl mx-auto px-4 py-8">
        {/* Header */}
        <div className="flex items-center gap-4 mb-8">
          <Link
            href="/copybot"
            className="p-2 rounded-lg bg-slate-800/50 border border-slate-700/50 text-slate-400 hover:text-white transition-colors"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </Link>
          <div>
            <h1 className="text-2xl font-bold text-white">Trade History</h1>
            <p className="text-slate-400 text-sm">
              All executed trades and performance metrics
            </p>
          </div>
        </div>

        {/* Stats Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">Total Trades</div>
            <div className="text-2xl font-bold text-white">
              {stats?.executed.total ?? 0}
            </div>
            <div className="text-xs text-slate-500 mt-1">
              {stats?.executed.lastHour ?? 0} in last hour
            </div>
          </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">24h Volume</div>
            <div className="text-2xl font-bold text-white">
              {stats?.executed.lastDay ?? 0}
            </div>
            <div className="text-xs text-slate-500 mt-1">trades executed</div>
          </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">Avg Latency</div>
            <div className="text-2xl font-bold text-indigo-400">
              {stats?.performance.avgLatencyMs ?? "—"}ms
            </div>
            <div className="text-xs text-slate-500 mt-1">execution time</div>
          </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">Avg Slippage</div>
            <div className="text-2xl font-bold text-amber-400">
              {stats?.performance.avgSlippagePct ?? "—"}%
            </div>
            <div className="text-xs text-slate-500 mt-1">
              {stats?.skipped.lastDay ?? 0} skipped (24h)
            </div>
          </div>
        </div>

        {/* Trades Table */}
        <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-700/50">
            <h2 className="text-lg font-semibold text-white">All Executed Trades</h2>
          </div>

          {isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
            </div>
          ) : trades.length === 0 ? (
            <div className="p-8 text-center text-slate-500">
              No trades executed yet
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-800/50 text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-left">Time</th>
                    <th className="px-4 py-3 text-left">Source</th>
                    <th className="px-4 py-3 text-left">Market</th>
                    <th className="px-4 py-3 text-center">Side</th>
                    <th className="px-4 py-3 text-right">Size</th>
                    <th className="px-4 py-3 text-right">Whale Price</th>
                    <th className="px-4 py-3 text-right">Our Price</th>
                    <th className="px-4 py-3 text-right">Difference</th>
                    <th className="px-4 py-3 text-right">Total Delay</th>
                    <th className="px-4 py-3 text-right">Exec Latency</th>
                    <th className="px-4 py-3 text-center">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/50">
                  {trades.map((trade) => {
                    const whalePrice = parseFloat(trade.requestedPrice);
                    const ourPrice = parseFloat(trade.executedPrice || trade.requestedPrice);
                    const priceDiff = ourPrice - whalePrice;
                    const priceDiffPct = whalePrice > 0 ? (priceDiff / whalePrice) * 100 : 0;
                    
                    // For BUY: positive diff = WORSE (paid more), negative = BETTER
                    // For SELL: positive diff = BETTER (sold higher), negative = WORSE
                    const isBuy = trade.side === "BUY";
                    const isWorse = isBuy ? priceDiff > 0 : priceDiff < 0;
                    const isSame = Math.abs(priceDiff) < 0.0001;
                    
                    return (
                      <tr key={trade.id} className="hover:bg-slate-800/30">
                        <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                          {trade.executedAt
                            ? new Date(trade.executedAt).toLocaleString()
                            : "—"}
                        </td>
                        <td className="px-4 py-3">
                          <span className="text-slate-300 font-mono text-xs">
                            {trade.watchedAddress?.label ||
                              (trade.watchedAddress?.address
                                ? `${trade.watchedAddress.address.slice(0, 6)}...${trade.watchedAddress.address.slice(-4)}`
                                : "—")}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="max-w-[200px] truncate text-white">
                            {trade.market?.marketQuestion || trade.marketId}
                          </div>
                          <div className="text-xs text-slate-500">
                            {trade.market?.outcomeName || "—"}
                          </div>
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
                          {parseFloat(
                            trade.executedSize || trade.requestedSize
                          ).toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-400 font-mono">
                          ${whalePrice.toFixed(4)}
                        </td>
                        <td className="px-4 py-3 text-right text-white font-mono">
                          ${ourPrice.toFixed(4)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className={`font-mono text-sm ${
                            isSame ? "text-slate-400" : isWorse ? "text-red-400" : "text-emerald-400"
                          }`}>
                            {priceDiff >= 0 ? "+" : ""}{priceDiff.toFixed(4)}
                          </div>
                          <div className={`text-xs ${
                            isSame ? "text-slate-500" : isWorse ? "text-red-400/70" : "text-emerald-400/70"
                          }`}>
                            {isSame ? "SAME" : isWorse ? (
                              isBuy ? `↑${Math.abs(priceDiffPct).toFixed(1)}% WORSE` : `↓${Math.abs(priceDiffPct).toFixed(1)}% WORSE`
                            ) : (
                              isBuy ? `↓${Math.abs(priceDiffPct).toFixed(1)}% BETTER` : `↑${Math.abs(priceDiffPct).toFixed(1)}% BETTER`
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono">
                          {trade.totalDelayMs != null ? (
                            <span className={
                              trade.totalDelayMs > 30000 ? "text-red-400" :
                              trade.totalDelayMs > 10000 ? "text-amber-400" :
                              "text-emerald-400"
                            }>
                              {trade.totalDelayMs >= 1000 
                                ? `${(trade.totalDelayMs / 1000).toFixed(1)}s`
                                : `${trade.totalDelayMs}ms`
                              }
                            </span>
                          ) : (
                            <span className="text-slate-500">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-400 font-mono">
                          {trade.executionLatencyMs
                            ? `${trade.executionLatencyMs}ms`
                            : "—"}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`px-2 py-0.5 rounded text-xs ${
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
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="p-4 border-t border-slate-700/50 flex items-center justify-between">
              <div className="text-sm text-slate-400">
                Page {page} of {totalPages}
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                  className="px-3 py-1 bg-slate-800 text-slate-300 rounded hover:bg-slate-700 disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages}
                  className="px-3 py-1 bg-slate-800 text-slate-300 rounded hover:bg-slate-700 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

