"use client";

import { useEffect, useState } from "react";
import Link from "next/link";

import { API_URL } from "../_utils/apiUrl";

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

interface Position {
  id: string;
  marketId: string;
  marketSlug: string | null;
  marketQuestion: string | null;
  outcomeId: string;
  outcomeName: string | null;
  size: string;
  averageEntryPrice: string;
  totalCost: string;
  realizedPnl: string;
  unrealizedPnl: string;
  lastPrice: string | null;
  isOpen: boolean;
  openedAt: string;
  closedAt: string | null;
  watchedAddress?: {
    id: string;
    address: string;
    label: string | null;
  };
}

interface PositionSummary {
  overall: {
    totalPositions: number;
    openPositions: number;
    closedPositions: number;
    totalRealizedPnl: string;
    realizedPnlOpen: string;
    realizedPnlClosed: string;
    totalUnrealizedPnl: string;
    totalCost: string;
  };
  topMarkets: Array<{
    marketQuestion: string | null;
    marketSlug: string | null;
    positionCount: number;
    totalSize: string;
    totalCost: string;
    realizedPnl: string;
    unrealizedPnl: string;
  }>;
}

export default function PositionsPage() {
  const [positions, setPositions] = useState<Position[]>([]);
  const [openPositionsForPnl, setOpenPositionsForPnl] = useState<Position[]>([]);
  const [summary, setSummary] = useState<PositionSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [filter, setFilter] = useState<"open" | "closed" | "all">("open");
  const [isRefreshing, setIsRefreshing] = useState(false);

  const fetchPositions = async () => {
    try {
      let url = `${API_URL}/api/positions`;
      if (filter === "open") {
        url += "?openOnly=true";
      } else if (filter === "closed") {
        url += "?closedOnly=true";
      }
      const res = await fetch(url);
      const data = await res.json();
      if (data.success) {
        setPositions(data.data);
      }
    } catch (error) {
      console.error("Failed to fetch positions:", error);
    }
  };

  const fetchSummary = async () => {
    try {
      const res = await fetch(`${API_URL}/api/positions/summary`);
      const data = await res.json();
      if (data.success) {
        setSummary(data.data);
      }
    } catch (error) {
      console.error("Failed to fetch summary:", error);
    }
  };

  const fetchOpenPositionsForPnl = async () => {
    try {
      const res = await fetch(`${API_URL}/api/positions?openOnly=true`);
      const data = await res.json();
      if (data.success) {
        setOpenPositionsForPnl(data.data);
      }
    } catch (error) {
      console.error("Failed to fetch open positions for P/L:", error);
    }
  };

  const refreshPrices = async () => {
    setIsRefreshing(true);
    try {
      await fetch(`${API_URL}/api/positions/refresh-prices`, {
        method: "POST",
      });
      await fetchPositions();
      await fetchSummary();
      await fetchOpenPositionsForPnl();
    } finally {
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    const loadData = async () => {
      setIsLoading(true);
      await Promise.all([fetchPositions(), fetchSummary(), fetchOpenPositionsForPnl()]);
      setIsLoading(false);
    };
    loadData();
  }, [filter]);

  // Calculate unrealized P/L dynamically from positions data
  const calculatedUnrealizedPnl = openPositionsForPnl
    .reduce((sum, p) => {
      const size = parseFloat(p.size);
      const entryPrice = parseFloat(p.averageEntryPrice);
      const lastPrice = p.lastPrice ? parseFloat(p.lastPrice) : entryPrice;
      const cost = parseFloat(p.totalCost);
      const currentValue = size * lastPrice;
      return sum + (currentValue - cost);
    }, 0);

  const realizedPnl = parseFloat(summary?.overall.totalRealizedPnl || "0");
  const realizedOpen = parseFloat(summary?.overall.realizedPnlOpen || "0");
  const realizedClosed = parseFloat(summary?.overall.realizedPnlClosed || "0");
  const totalPnl = realizedPnl + calculatedUnrealizedPnl;

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900">
      <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0icmdiYSgyNTUsMjU1LDI1NSwwLjAzKSIgc3Ryb2tlLXdpZHRoPSIxIi8+PC9wYXR0ZXJuPjwvZGVmcz48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSJ1cmwoI2dyaWQpIi8+PC9zdmc+')] opacity-50" />

      <div className="relative max-w-7xl mx-auto px-4 py-8">
        {/* Header */}
        <div className="flex items-center justify-between mb-8">
          <div className="flex items-center gap-4">
            <Link
              href="/copybot"
              className="p-2 rounded-lg bg-slate-800/50 border border-slate-700/50 text-slate-400 hover:text-white transition-colors"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </Link>
            <div>
              <h1 className="text-2xl font-bold text-white">Positions</h1>
              <p className="text-slate-400 text-sm">
                Manage and track your copy-traded positions
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={refreshPrices}
              disabled={isRefreshing}
              className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-500 disabled:opacity-50 flex items-center gap-2"
            >
              <svg
                className={`w-4 h-4 ${isRefreshing ? "animate-spin" : ""}`}
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              Refresh Prices
            </button>
          </div>
        </div>

        {/* Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-6 gap-4 mb-8">
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">Total P/L</div>
            <div
              className={`text-2xl font-bold ${
                totalPnl >= 0 ? "text-emerald-400" : "text-red-400"
              }`}
            >
              {totalPnl >= 0 ? "+" : ""}${totalPnl.toFixed(2)}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              R: ${realizedPnl.toFixed(2)} / U: ${calculatedUnrealizedPnl.toFixed(2)}
              <span className="block">
                R(Open): ${realizedOpen.toFixed(2)} / R(Closed): ${realizedClosed.toFixed(2)}
              </span>
            </div>
          </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">P/L Breakdown</div>
            <div className="text-sm text-slate-200 space-y-1">
              <div className="flex items-center justify-between">
                <span>Realized (Open)</span>
                <span className={`${realizedOpen >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                  {realizedOpen >= 0 ? "+" : ""}${realizedOpen.toFixed(2)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Realized (Closed)</span>
                <span className={`${realizedClosed >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                  {realizedClosed >= 0 ? "+" : ""}${realizedClosed.toFixed(2)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span>Unrealized (Open)</span>
                <span className={`${calculatedUnrealizedPnl >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                  {calculatedUnrealizedPnl >= 0 ? "+" : ""}${calculatedUnrealizedPnl.toFixed(2)}
                </span>
              </div>
            </div>
          </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">Open Positions</div>
            <div className="text-2xl font-bold text-emerald-400">
              {summary?.overall.openPositions ?? 0}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              Active bets
            </div>
          </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">Total Invested</div>
            <div className="text-2xl font-bold text-cyan-400">
              ${parseFloat(summary?.overall.totalCost || "0").toFixed(2)}
            </div>
            <div className="mt-1 text-xs text-slate-500">
              Capital at risk
            </div>
          </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">Closed Positions</div>
            <div className="text-2xl font-bold text-slate-400">
              {summary?.overall.closedPositions ?? 0}
            </div>
            <div className="mt-1 text-xs">
              <span className="text-emerald-400">
                {positions.filter(p => !p.isOpen && parseFloat(p.realizedPnl) > 0).length} won
              </span>
              {" / "}
              <span className="text-red-400">
                {positions.filter(p => !p.isOpen && parseFloat(p.realizedPnl) < 0).length} lost
              </span>
            </div>
          </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">ROI</div>
            <div
              className={`text-2xl font-bold ${
                totalPnl >= 0 ? "text-emerald-400" : "text-red-400"
              }`}
            >
              {parseFloat(summary?.overall.totalCost || "0") > 0 
                ? `${((totalPnl / parseFloat(summary?.overall.totalCost || "1")) * 100).toFixed(1)}%`
                : "—"
              }
            </div>
            <div className="mt-1 text-xs text-slate-500">
              Return on investment
            </div>
          </div>
        </div>

        {/* Filter Tabs */}
        <div className="flex items-center gap-2 mb-4">
          <div className="flex bg-slate-800 rounded-lg p-1">
            <button
              onClick={() => setFilter("open")}
              className={`px-4 py-2 rounded-md transition-colors flex items-center gap-2 ${
                filter === "open"
                  ? "bg-emerald-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              Open ({summary?.overall.openPositions ?? 0})
            </button>
            <button
              onClick={() => setFilter("closed")}
              className={`px-4 py-2 rounded-md transition-colors ${
                filter === "closed"
                  ? "bg-slate-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Closed ({summary?.overall.closedPositions ?? 0})
            </button>
            <button
              onClick={() => setFilter("all")}
              className={`px-4 py-2 rounded-md transition-colors ${
                filter === "all"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              All ({summary?.overall.totalPositions ?? 0})
            </button>
          </div>
          <div className="text-sm text-slate-500 ml-4">
            {filter === "open" && "Showing active positions"}
            {filter === "closed" && "Showing completed/settled positions"}
            {filter === "all" && "Showing all positions"}
          </div>
        </div>

        {/* Positions Table */}
        <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl overflow-hidden">
          {isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
            </div>
          ) : positions.length === 0 ? (
            <div className="p-8 text-center text-slate-500">
              No positions found
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-800/50 text-slate-400 sticky top-0">
                  <tr>
                    <th className="px-4 py-3 text-left">Market</th>
                    <th className="px-4 py-3 text-left">Outcome</th>
                    <th className="px-4 py-3 text-left">Copied from</th>
                    <th className="px-4 py-3 text-right">Size</th>
                    <th className="px-4 py-3 text-right">Entry</th>
                    <th className="px-4 py-3 text-right">Current</th>
                    <th className="px-4 py-3 text-right">Cost</th>
                    <th className="px-4 py-3 text-right">Value</th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">P/L</th>
                    <th className="px-4 py-3 text-center">{filter === "closed" ? "Closed" : "Age"}</th>
                    <th className="px-4 py-3 text-center">{filter === "closed" ? "Result" : "Status"}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/50">
                  {positions.map((position) => {
                    const size = parseFloat(position.size);
                    const entryPrice = parseFloat(position.averageEntryPrice);
                    const lastPrice = position.lastPrice ? parseFloat(position.lastPrice) : entryPrice;
                    const cost = parseFloat(position.totalCost);
                    const currentValue = size * lastPrice;
                    // For open positions, calculate unrealized P/L from current value vs cost.
                    // For closed positions, show realized P/L so the table sums to the Realized (Closed) total.
                    const unrealizedPnl = position.isOpen ? (currentValue - cost) : 0;
                    const cumulativeRealizedPnl = parseFloat(position.realizedPnl);
                    const closedSnapshotPnl = (lastPrice - entryPrice) * size;
                    const displayPnl = position.isOpen ? unrealizedPnl : cumulativeRealizedPnl;
                    const pnlPercent = cost > 0 ? (displayPnl / cost) * 100 : 0;

                    // Calculate age
                    const openedDate = new Date(position.openedAt);
                    const endDate = position.closedAt ? new Date(position.closedAt) : new Date();
                    const ageMs = endDate.getTime() - openedDate.getTime();
                    const ageSecTotal = Math.max(0, Math.floor(ageMs / 1000));
                    const ageDays = Math.floor(ageSecTotal / (24 * 60 * 60));
                    const remAfterDays = ageSecTotal % (24 * 60 * 60);
                    const ageHours = Math.floor(remAfterDays / (60 * 60));
                    const remAfterHours = remAfterDays % (60 * 60);
                    const ageMinutes = Math.floor(remAfterHours / 60);
                    const ageSeconds = remAfterHours % 60;

                    // Under 24h: show Hh Mm Ss for better visibility during live testing.
                    // 24h+: keep compact (Xd Yh).
                    const ageDisplay =
                      ageDays > 0
                        ? `${ageDays}d ${ageHours}h`
                        : `${ageHours}h ${ageMinutes}m ${String(ageSeconds).padStart(2, "0")}s`;

                      // Determine row styling based on position status
                      const rowBgClass = position.isOpen 
                        ? 'hover:bg-slate-800/30' 
                        : displayPnl > 0 
                          ? 'hover:bg-emerald-900/20 bg-emerald-900/10' 
                          : displayPnl < 0 
                            ? 'hover:bg-red-900/20 bg-red-900/10' 
                            : 'hover:bg-slate-800/30 opacity-60';

                      return (
                      <tr key={position.id} className={rowBgClass}>
                        <td className="px-4 py-3">
                          <a
                            href={position.marketSlug 
                              ? `https://polymarket.com/event/${position.marketSlug}`
                              : `https://polymarket.com/event?c=${position.marketId}`
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block max-w-[200px] truncate text-indigo-400 hover:text-indigo-300 hover:underline transition-colors"
                            title={position.marketQuestion || position.marketId}
                          >
                            {position.marketQuestion || `${position.marketId.slice(0, 10)}...${position.marketId.slice(-6)}`}
                          </a>
                        </td>
                        <td className="px-4 py-3">
                          <span className="font-medium text-white">
                            {position.outcomeName || "—"}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="text-cyan-400 font-mono text-xs">
                            {position.watchedAddress?.label ||
                              position.watchedAddress?.address?.slice(0, 8) ||
                              "—"}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right text-white font-mono">
                          {size.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-400 font-mono">
                          ${entryPrice.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono">
                          <span className={lastPrice > entryPrice ? 'text-emerald-400' : lastPrice < entryPrice ? 'text-red-400' : 'text-white'}>
                            ${lastPrice.toFixed(2)}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right text-slate-400 font-mono">
                          ${cost.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right text-white font-mono">
                          ${currentValue.toFixed(2)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div
                            className={`font-mono font-semibold ${displayPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}
                            title={
                              position.isOpen
                                ? undefined
                                : `Snapshot P/L (lastPrice - entryPrice): ${closedSnapshotPnl >= 0 ? "+" : ""}$${closedSnapshotPnl.toFixed(2)}`
                            }
                          >
                            {displayPnl >= 0 ? '+' : ''}${displayPnl.toFixed(2)}
                          </div>
                          {position.isOpen && cost > 0 && (
                            <div className={`text-xs ${pnlPercent >= 0 ? 'text-emerald-500' : 'text-red-500'}`}>
                              {pnlPercent >= 0 ? '+' : ''}{pnlPercent.toFixed(1)}%
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-center text-slate-500 text-xs">
                          {position.isOpen ? (
                            <span title={`Opened ${openedDate.toLocaleString()}`}>
                              {ageDisplay}
                            </span>
                          ) : (
                            <div>
                              <div className="text-slate-400">
                                {position.closedAt ? new Date(position.closedAt).toLocaleDateString() : '—'}
                              </div>
                              <div className="text-slate-600">
                                {position.closedAt ? new Date(position.closedAt).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : ''}
                              </div>
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-center">
                          {position.isOpen ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs bg-emerald-500/20 text-emerald-400">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                              Open
                            </span>
                          ) : displayPnl > 0 ? (
                            <span className="px-2 py-0.5 rounded text-xs bg-emerald-500/20 text-emerald-400 font-semibold">
                              ✓ WON
                            </span>
                          ) : displayPnl < 0 ? (
                            <span className="px-2 py-0.5 rounded text-xs bg-red-500/20 text-red-400 font-semibold">
                              ✗ LOST
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded text-xs bg-slate-500/20 text-slate-400">
                              Settled
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Top Markets */}
        {summary?.topMarkets && summary.topMarkets.length > 0 && (
          <div className="mt-8">
            <h2 className="text-lg font-semibold text-white mb-4">
              Top Markets by Exposure
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {summary.topMarkets.map((market, idx) => {
                const unrealizedPnl = parseFloat(market.unrealizedPnl || "0");
                const totalCost = parseFloat(market.totalCost || "0");
                const pnlPercent = totalCost > 0 ? (unrealizedPnl / totalCost) * 100 : 0;
                
                return (
                  <div
                    key={market.marketQuestion || idx}
                    className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4"
                  >
                    <a
                      href={market.marketSlug 
                        ? `https://polymarket.com/event/${market.marketSlug}`
                        : "#"
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-white font-medium truncate mb-2 block hover:text-indigo-400 transition-colors"
                      title={market.marketQuestion || "Unknown Market"}
                    >
                      {market.marketQuestion || "Unknown Market"}
                    </a>
                    <div className="grid grid-cols-2 gap-2 text-sm">
                      <div>
                        <div className="text-slate-500">Positions</div>
                        <div className="text-white">{market.positionCount}</div>
                      </div>
                      <div>
                        <div className="text-slate-500">Total Size</div>
                        <div className="text-white font-mono">
                          {parseFloat(market.totalSize).toFixed(2)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Total Cost</div>
                        <div className="text-white font-mono">
                          ${totalCost.toFixed(2)}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Unrealized P/L</div>
                        <div
                          className={`font-mono ${
                            unrealizedPnl >= 0
                              ? "text-emerald-400"
                              : "text-red-400"
                          }`}
                        >
                          {unrealizedPnl >= 0 ? "+" : ""}${unrealizedPnl.toFixed(2)}
                          <span className="text-xs ml-1 opacity-70">
                            ({pnlPercent >= 0 ? "+" : ""}{pnlPercent.toFixed(1)}%)
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

