"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useCopyBotStore } from "../_store";
import { API_URL } from "../_utils/apiUrl";

type PnlPeriod = "1d" | "7d" | "1m" | "1y" | "all";

interface SystemError {
  id: string;
  source: string;
  severity: string;
  message: string;
  stack?: string;
  resolved: boolean;
  createdAt: string;
}

interface FailedJob {
  id: string;
  name: string;
  data: {
    executionIntentId: string;
    marketId: string;
    side: string;
    scaledSize: string;
  };
  failedReason: string;
  stacktrace?: string;
  attemptsMade: number;
  timestamp: number;
  finishedOn: number;
}

export function StatsCards() {
  const { status, resetTradingBasePnl } = useCopyBotStore();
  const [showErrorsModal, setShowErrorsModal] = useState(false);
  const [showFailedJobsModal, setShowFailedJobsModal] = useState(false);
  const [errors, setErrors] = useState<SystemError[]>([]);

  // Reconciliation state
  const [reconcileLoading, setReconcileLoading] = useState(false);
  const [reconcileFixing, setReconcileFixing] = useState(false);
  const [reconcileStatus, setReconcileStatus] = useState<"idle" | "synced" | "issues">("idle");
  const [reconcileIssues, setReconcileIssues] = useState(0);
  const [reconcileMessage, setReconcileMessage] = useState<string | null>(null);

  const runReconciliation = async () => {
    setReconcileLoading(true);
    setReconcileMessage(null);
    try {
      const response = await fetch(`${API_URL}/api/system/reconcile`);
      const data = await response.json();
      if (data.success) {
        const issues = data.data.missingInDb.length + data.data.missingOnChain.length;
        setReconcileIssues(issues);
        setReconcileStatus(issues === 0 ? "synced" : "issues");
      }
    } catch {
      setReconcileStatus("idle");
    } finally {
      setReconcileLoading(false);
    }
  };

  const autoFixReconciliation = async () => {
    setReconcileFixing(true);
    setReconcileMessage(null);
    try {
      const response = await fetch(`${API_URL}/api/system/reconcile/fix`, { method: "POST" });
      const data = await response.json();
      if (data.success) {
        // Update status based on reconciliation result returned by fix endpoint
        const reconciliation = data.data?.reconciliation;
        if (reconciliation) {
          const issues = reconciliation.missingInDb.length + reconciliation.missingOnChain.length;
          setReconcileIssues(issues);
          setReconcileStatus(issues === 0 ? "synced" : "issues");
        }
        const imported = data.data?.fixes?.imported ?? 0;
        const closed = data.data?.fixes?.closed ?? 0;
        setReconcileMessage(`Fixed: imported ${imported}, closed ${closed}`);
        // Clear message after a short time to keep the card compact
        setTimeout(() => setReconcileMessage(null), 8000);
      } else {
        setReconcileMessage(data.error || "Auto-fix failed");
      }
    } catch (error) {
      console.error("Error auto-fixing reconciliation:", error);
      setReconcileMessage("Auto-fix failed");
    } finally {
      setReconcileFixing(false);
    }
  };

  // P/L time period state
  const [pnlPeriod, setPnlPeriod] = useState<PnlPeriod>("all");
  const [periodPnl, setPeriodPnl] = useState<{
    realizedPnl: string;
    unrealizedPnl: string;
    totalPnl: string;
  } | null>(null);
  const [loadingPnl, setLoadingPnl] = useState(false);

  // Fetch P/L when period changes
  useEffect(() => {
    const fetchPnlByPeriod = async () => {
      setLoadingPnl(true);
      try {
        const res = await fetch(`${API_URL}/api/system/pnl-by-period?period=${pnlPeriod}`);
        const data = await res.json();
        if (data.success) {
          setPeriodPnl(data.data);
        }
      } catch (error) {
        console.error("Error fetching P/L by period:", error);
      }
      setLoadingPnl(false);
    };

    fetchPnlByPeriod();
    // Refresh every 30 seconds
    const interval = setInterval(fetchPnlByPeriod, 30000);
    return () => clearInterval(interval);
  }, [pnlPeriod]);
  const [failedJobs, setFailedJobs] = useState<FailedJob[]>([]);
  const [loadingErrors, setLoadingErrors] = useState(false);
  const [loadingFailedJobs, setLoadingFailedJobs] = useState(false);

  const globalPnl = status?.globalPnl;
  const tradeStream = status?.tradeStream;
  const watcher = status?.watcher;
  const totalPnl = parseFloat(globalPnl?.totalPnl || "0");
  const realizedPnl = parseFloat(globalPnl?.realizedPnl || "0");
  const unrealizedPnl = parseFloat(globalPnl?.unrealizedPnl || "0");

  // In dry run mode, "starting" is the simulated account balance stored in backend settings.
  const dryRunStartingBalance = status?.settings?.accountBalance ?? 100;

  const formatPnl = (value: number) => {
    const formatted = Math.abs(value).toFixed(2);
    return value >= 0 ? `+$${formatted}` : `-$${formatted}`;
  };

  const getPnlColor = (value: number) => {
    if (value > 0) return "text-emerald-400";
    if (value < 0) return "text-red-400";
    return "text-slate-400";
  };

  const formatUptime = (ms: number | null | undefined): string => {
    if (!ms) return "—";
    const seconds = Math.floor(ms / 1000);
    const minutes = Math.floor(seconds / 60);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);

    if (days > 0) {
      return `${days}d ${hours % 24}h ${minutes % 60}m`;
    }
    if (hours > 0) {
      return `${hours}h ${minutes % 60}m`;
    }
    if (minutes > 0) {
      return `${minutes}m ${seconds % 60}s`;
    }
    return `${seconds}s`;
  };

  const fetchErrors = async () => {
    setLoadingErrors(true);
    try {
      const res = await fetch(`${API_URL}/api/system/errors?limit=50`);
      const data = await res.json();
      if (data.success) {
        setErrors(data.data);
      }
    } catch (error) {
      console.error("Failed to fetch errors:", error);
    } finally {
      setLoadingErrors(false);
    }
  };

  const fetchFailedJobs = async () => {
    setLoadingFailedJobs(true);
    try {
      const res = await fetch(`${API_URL}/api/system/failed-jobs`);
      const data = await res.json();
      if (data.success) {
        setFailedJobs(data.data);
      }
    } catch (error) {
      console.error("Failed to fetch failed jobs:", error);
    } finally {
      setLoadingFailedJobs(false);
    }
  };

  const retryJob = async (jobId: string) => {
    try {
      await fetch(`${API_URL}/api/system/failed-jobs/${jobId}/retry`, { method: "POST" });
      fetchFailedJobs();
    } catch (error) {
      console.error("Failed to retry job:", error);
    }
  };

  const removeJob = async (jobId: string) => {
    try {
      await fetch(`${API_URL}/api/system/failed-jobs/${jobId}`, { method: "DELETE" });
      fetchFailedJobs();
    } catch (error) {
      console.error("Failed to remove job:", error);
    }
  };

  const handleErrorsClick = () => {
    setShowErrorsModal(true);
    fetchErrors();
  };

  const handleFailedJobsClick = () => {
    setShowFailedJobsModal(true);
    fetchFailedJobs();
  };

  const formatOptionalTime = (value?: string | null) => {
    if (!value) return "never";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "unknown" : date.toLocaleTimeString();
  };

  return (
    <div className="grid grid-cols-2 md:grid-cols-6 gap-4">
      {/* Wallet & Portfolio Overview */}
      <div
        className={`bg-slate-900/50 backdrop-blur border rounded-xl p-4 ${
          status?.settings?.dryRunMode ? "border-amber-600/50" : "border-indigo-700/50"
        }`}
      >
        <div className="flex items-center justify-between mb-1">
          <span className="text-slate-400 text-sm font-medium">
            {status?.settings?.dryRunMode ? "🧪 Dry Run" : "Portfolio"}
          </span>
          <button
            onClick={() => {
              if (confirm("Reset P/L tracking to zero? This starts fresh.")) {
                resetTradingBasePnl();
              }
            }}
            className="text-xs text-slate-500 hover:text-indigo-400 transition-colors"
            title="Reset P/L tracking"
          >
            Reset
          </button>
        </div>

        {status?.settings?.dryRunMode ? (
          // DRY RUN MODE - Derive everything from P/L (source of truth)
          <>
            {(() => {
              // Total P/L is the source of truth - it's calculated from actual trades
              const totalPnlValue = totalPnl; // realized + unrealized from P/L card
              const totalValue = dryRunStartingBalance + totalPnlValue;
              const invested = parseFloat(globalPnl?.openPositionsCost || "0");
              // Cash = Total Value - Position Market Value
              // Position Market Value = Cost + Unrealized P/L
              const unrealizedPnlValue = parseFloat(globalPnl?.unrealizedPnl || "0");
              const positionMarketValue = invested + unrealizedPnlValue;
              const cash = totalValue - positionMarketValue;

              return (
                <>
                  <div className={`text-2xl font-bold ${totalPnlValue >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                    ${totalValue.toFixed(2)}
                  </div>
                  <div className="mt-1 text-xs space-y-0.5">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Cash:</span>
                      <span className="text-slate-400 font-mono">${cash.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Positions:</span>
                      <span className="text-cyan-400 font-mono">${positionMarketValue.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">P/L:</span>
                      <span className={`font-mono ${totalPnlValue >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                        {totalPnlValue >= 0 ? "+" : ""}${totalPnlValue.toFixed(2)}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Peak Invested:</span>
                      <span className="text-violet-400 font-mono">
                        ${parseFloat(globalPnl?.peakInvested || "0").toFixed(2)}
                      </span>
                    </div>
                  </div>
                </>
              );
            })()}
            <div className="mt-2 pt-2 border-t border-slate-700/50 text-xs">
              <div className="text-amber-400/80 text-center">Simulated trades only</div>
              {watcher?.isRunning && watcher.uptimeMs && (
                <div className="flex justify-between mt-1.5 text-slate-500">
                  <span>Uptime:</span>
                  <span className="text-slate-400 font-mono">{formatUptime(watcher.uptimeMs)}</span>
                </div>
              )}
            </div>
          </>
        ) : (
          // LIVE MODE - Show real wallet
          <>
            {/* Total Value = Wallet + Invested */}
            <div className="text-2xl font-bold text-indigo-400">
              $
              {((status?.positionSizing?.walletBalance ?? 0) + parseFloat(globalPnl?.openPositionsCost || "0")).toFixed(
                2,
              )}
            </div>
            <div className="mt-1 text-xs space-y-0.5">
              <div className="flex justify-between">
                <span className="text-slate-500">Wallet (USDC.e):</span>
                <span className="text-emerald-400 font-mono">
                  ${status?.positionSizing?.walletBalance?.toFixed(2) ?? "0.00"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Invested:</span>
                <span className="text-cyan-400 font-mono">
                  ${parseFloat(globalPnl?.openPositionsCost || "0").toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Peak Invested:</span>
                <span className="text-violet-400 font-mono">
                  ${parseFloat(globalPnl?.peakInvested || "0").toFixed(2)}
                </span>
              </div>
            </div>
            <div className="mt-2 pt-2 border-t border-slate-700/50 text-xs space-y-0.5">
              <div className="flex justify-between">
                <span className="text-slate-500">Trade size:</span>
                <span className="text-slate-300 font-mono">
                  ${status?.positionSizing?.tradeAmount?.toFixed(2) ?? "2.00"} (
                  {status?.positionSizing?.tradePercent ?? 2}%)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Max/market:</span>
                <span className="text-amber-400 font-mono">
                  ${status?.positionSizing?.maxPerMarket?.toFixed(2) ?? "5.00"} (
                  {status?.positionSizing?.maxMarketPercent ?? 5}%)
                </span>
              </div>
              {watcher?.isRunning && watcher.uptimeMs && (
                <div className="flex justify-between mt-1">
                  <span className="text-slate-500">Uptime:</span>
                  <span className="text-slate-400 font-mono">{formatUptime(watcher.uptimeMs)}</span>
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Total P/L with Time Selector */}
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
        <div className="flex items-center justify-between mb-1">
          <span className="text-slate-400 text-sm font-medium">P/L</span>
          <div className="flex gap-0.5">
            {(["1d", "7d", "1m", "1y", "all"] as PnlPeriod[]).map(period => (
              <button
                key={period}
                onClick={() => setPnlPeriod(period)}
                className={`px-1.5 py-0.5 text-[10px] rounded transition-colors ${
                  pnlPeriod === period
                    ? "bg-indigo-600 text-white"
                    : "text-slate-500 hover:text-slate-300 hover:bg-slate-800"
                }`}
              >
                {period === "1d"
                  ? "1D"
                  : period === "7d"
                    ? "7D"
                    : period === "1m"
                      ? "1M"
                      : period === "1y"
                        ? "1Y"
                        : "All"}
              </button>
            ))}
          </div>
        </div>
        {/* Show TRUE P/L (portfolio change) in LIVE mode when initial balance is set */}
        {!status?.settings?.dryRunMode && globalPnl?.truePnl != null ? (
          <>
            <div
              className={`text-2xl font-bold ${getPnlColor(parseFloat(globalPnl.truePnl))}`}
              title={`Portfolio: $${parseFloat(globalPnl.currentPortfolio || "0").toFixed(2)} - Started: $${globalPnl.initialWalletBalance?.toFixed(2)}`}
            >
              {formatPnl(parseFloat(globalPnl.truePnl))}
            </div>
            <div className="mt-2 text-xs space-y-0.5">
              <div className="flex gap-2">
                <span className={getPnlColor(realizedPnl)}>R: {formatPnl(realizedPnl)}</span>
                <span className={getPnlColor(unrealizedPnl)}>U: {formatPnl(unrealizedPnl)}</span>
              </div>
              <div className="text-slate-500 text-[10px]">
                Started: ${globalPnl.initialWalletBalance?.toFixed(2)} → Now: $
                {parseFloat(globalPnl.currentPortfolio || "0").toFixed(2)}
              </div>
            </div>
          </>
        ) : (
          <>
            <div
              className={`text-2xl font-bold ${loadingPnl ? "text-slate-500" : getPnlColor(parseFloat(periodPnl?.totalPnl || String(totalPnl)))}`}
            >
              {loadingPnl ? "..." : formatPnl(parseFloat(periodPnl?.totalPnl || String(totalPnl)))}
            </div>
            <div className="mt-2 flex gap-2 text-xs">
              <span className={getPnlColor(parseFloat(periodPnl?.realizedPnl || String(realizedPnl)))}>
                R: {formatPnl(parseFloat(periodPnl?.realizedPnl || String(realizedPnl)))}
              </span>
              <span className={getPnlColor(parseFloat(periodPnl?.unrealizedPnl || String(unrealizedPnl)))}>
                U: {formatPnl(parseFloat(periodPnl?.unrealizedPnl || String(unrealizedPnl)))}
              </span>
            </div>
          </>
        )}
      </div>

      {/* Positions & Trades */}
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
        <div className="flex justify-between items-start">
          <div>
            <div className="text-slate-400 text-sm font-medium mb-1">Open Positions</div>
            <div className="text-2xl font-bold text-white">
              {globalPnl?.openPositionsCount ?? 0}
              <span className="text-slate-500 text-sm font-normal ml-1">
                / {status?.settings.maxOpenPositions ?? 100}
              </span>
            </div>
          </div>
          <div className="text-right">
            <div className="text-slate-400 text-sm font-medium mb-1">Total Trades</div>
            <div className="text-2xl font-bold text-white">{globalPnl?.totalTradesCount ?? 0}</div>
          </div>
        </div>
        <div className="mt-2 text-xs flex justify-between">
          <div className="flex gap-1">
            <span className="text-slate-500">Unrealized:</span>
            <span className={getPnlColor(unrealizedPnl)}>{formatPnl(unrealizedPnl)}</span>
          </div>
          <div className="text-slate-500">
            Tracked Wallets: {globalPnl?.activeAddressesCount ?? 0}/{globalPnl?.addressesCount ?? 0}
          </div>
        </div>
      </div>

      {/* System Health */}
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
        <div className="text-slate-400 text-sm font-medium mb-1">System</div>
        <div className="text-2xl font-bold">
          {status?.recentErrorsCount ? (
            <span className="text-red-400">{status.recentErrorsCount} errors</span>
          ) : (
            <span className="text-emerald-400">Healthy</span>
          )}
        </div>
        <div className="mt-2 flex flex-col gap-1 text-xs">
          <button
            onClick={handleErrorsClick}
            className="text-left text-slate-400 hover:text-slate-300 hover:underline cursor-pointer transition-colors"
          >
            View errors →
          </button>
          <button
            onClick={handleFailedJobsClick}
            className="text-left text-slate-400 hover:text-slate-300 hover:underline cursor-pointer transition-colors"
          >
            Failed jobs →
          </button>
        </div>
      </div>

      {/* Data Sync */}
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
        <div className="text-slate-400 text-sm font-medium mb-1">Data Sync</div>
        <div className="text-2xl font-bold">
          {reconcileFixing ? (
            <span className="text-slate-400">Fixing...</span>
          ) : reconcileLoading ? (
            <span className="text-slate-400">Checking...</span>
          ) : reconcileStatus === "synced" ? (
            <span className="text-emerald-400">✓ Synced</span>
          ) : reconcileStatus === "issues" ? (
            <span className="text-amber-400">{reconcileIssues} issues</span>
          ) : (
            <span className="text-slate-500">—</span>
          )}
        </div>
        <div className="mt-2 flex items-center gap-2">
          <button
            onClick={runReconciliation}
            disabled={reconcileLoading || reconcileFixing}
            className="text-xs px-2 py-1 bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-600 text-white rounded transition-colors"
          >
            {reconcileLoading ? "..." : "Check Sync"}
          </button>
          <button
            onClick={autoFixReconciliation}
            disabled={reconcileLoading || reconcileFixing}
            className="text-xs px-2 py-1 bg-amber-600 hover:bg-amber-500 disabled:bg-slate-600 text-white rounded transition-colors"
            title="Import missing positions and close stale ones"
          >
            {reconcileFixing ? "..." : "Auto Fix"}
          </button>
        </div>
        {reconcileMessage && <div className="mt-2 text-xs text-slate-400">{reconcileMessage}</div>}
      </div>

      {/* Trade Stream - only show when enabled */}
      {tradeStream?.enabled && (
        <Link
          href="/copybot/stream"
          className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4 hover:border-indigo-600/60 transition-colors"
        >
          <div className="text-slate-400 text-sm font-medium mb-1">Trade Stream</div>
          <div className={`text-2xl font-bold ${tradeStream.connected ? "text-emerald-400" : "text-red-400"}`}>
            {tradeStream.connected ? "Live" : "Offline"}
          </div>
          <div className="mt-1 text-xs space-y-0.5">
            <div className="flex justify-between">
              <span className="text-slate-500">Assets:</span>
              <span className="text-slate-300 font-mono">{tradeStream.assetsCount}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Last msg:</span>
              <span className="text-slate-400">{formatOptionalTime(tradeStream.lastMessageAt)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Subscribed:</span>
              <span className="text-slate-400">{formatOptionalTime(tradeStream.lastSubscribedAt)}</span>
            </div>
          </div>
          {tradeStream.latency && tradeStream.latency.count > 0 && (
            <div className="mt-2 pt-2 border-t border-slate-700/50 text-xs space-y-0.5">
              <div className="flex justify-between">
                <span className="text-slate-500">Avg:</span>
                <span className="text-slate-300 font-mono">{Math.round(tradeStream.latency.avgMs)}ms</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">P50/P90:</span>
                <span className="text-slate-300 font-mono">
                  {Math.round(tradeStream.latency.p50Ms)} / {Math.round(tradeStream.latency.p90Ms)}ms
                </span>
              </div>
            </div>
          )}
        </Link>
      )}

      {/* Errors Modal */}
      {showErrorsModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl max-w-3xl w-full max-h-[80vh] overflow-hidden flex flex-col">
            <div className="p-4 border-b border-slate-700 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">System Errors ({errors.length})</h3>
              <button
                onClick={() => setShowErrorsModal(false)}
                className="text-slate-400 hover:text-white transition-colors"
              >
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="flex-1 overflow-auto p-4">
              {loadingErrors ? (
                <div className="flex items-center justify-center py-8">
                  <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full" />
                </div>
              ) : errors.length === 0 ? (
                <div className="text-center text-slate-500 py-8">No errors found</div>
              ) : (
                <div className="space-y-3">
                  {errors.map(error => (
                    <div
                      key={error.id}
                      className={`p-3 rounded-lg border ${
                        error.resolved ? "bg-slate-800/50 border-slate-700" : "bg-red-900/20 border-red-800/50"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1">
                            <span
                              className={`px-2 py-0.5 rounded text-xs font-medium ${
                                error.severity === "error"
                                  ? "bg-red-500/20 text-red-400"
                                  : error.severity === "warning"
                                    ? "bg-amber-500/20 text-amber-400"
                                    : "bg-blue-500/20 text-blue-400"
                              }`}
                            >
                              {error.severity.toUpperCase()}
                            </span>
                            <span className="text-xs text-slate-500">{error.source}</span>
                            <span className="text-xs text-slate-600">{new Date(error.createdAt).toLocaleString()}</span>
                          </div>
                          <p className="text-sm text-white break-words">{error.message}</p>
                          {error.stack && (
                            <details className="mt-2">
                              <summary className="text-xs text-slate-500 cursor-pointer hover:text-slate-400">
                                Stack trace
                              </summary>
                              <pre className="mt-1 text-xs text-slate-500 overflow-x-auto whitespace-pre-wrap bg-slate-800 p-2 rounded">
                                {error.stack}
                              </pre>
                            </details>
                          )}
                        </div>
                        {error.resolved && <span className="text-xs text-emerald-400 shrink-0">✓ Resolved</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-4 border-t border-slate-700 flex justify-between">
              <button
                onClick={async () => {
                  if (confirm("Clear all errors? This cannot be undone.")) {
                    try {
                      await fetch(`${API_URL}/api/system/errors`, { method: "DELETE" });
                      setErrors([]);
                    } catch (error) {
                      console.error("Failed to clear errors:", error);
                    }
                  }
                }}
                className="px-4 py-2 bg-red-600/20 hover:bg-red-600/30 text-red-400 rounded-lg transition-colors"
              >
                Clear All Errors
              </button>
              <button
                onClick={() => setShowErrorsModal(false)}
                className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Failed Jobs Modal */}
      {showFailedJobsModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl max-w-4xl w-full max-h-[80vh] overflow-hidden flex flex-col">
            <div className="p-4 border-b border-slate-700 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-white">Failed Jobs ({failedJobs.length})</h3>
              <button
                onClick={() => setShowFailedJobsModal(false)}
                className="text-slate-400 hover:text-white transition-colors"
              >
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <div className="flex-1 overflow-auto p-4">
              {loadingFailedJobs ? (
                <div className="flex items-center justify-center py-8">
                  <div className="animate-spin w-6 h-6 border-2 border-amber-500 border-t-transparent rounded-full" />
                </div>
              ) : failedJobs.length === 0 ? (
                <div className="text-center text-slate-500 py-8">No failed jobs</div>
              ) : (
                <div className="space-y-3">
                  {failedJobs.map(job => (
                    <div key={job.id} className="p-3 rounded-lg border bg-amber-900/20 border-amber-800/50">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1 flex-wrap">
                            <span className="px-2 py-0.5 rounded text-xs font-medium bg-amber-500/20 text-amber-400">
                              {job.data?.side || "UNKNOWN"}
                            </span>
                            <span className="text-xs text-slate-400 font-mono">
                              {job.data?.scaledSize ? parseFloat(job.data.scaledSize).toFixed(4) : "?"} shares
                            </span>
                            <span className="text-xs text-slate-500">Attempts: {job.attemptsMade}</span>
                            <span className="text-xs text-slate-600">
                              {job.finishedOn ? new Date(job.finishedOn).toLocaleString() : ""}
                            </span>
                          </div>
                          <p className="text-sm text-red-400 font-medium mb-1">{job.failedReason}</p>
                          <p className="text-xs text-slate-500 font-mono truncate">
                            Market: {job.data?.marketId?.substring(0, 20)}...
                          </p>
                          {job.stacktrace && (
                            <details className="mt-2">
                              <summary className="text-xs text-slate-500 cursor-pointer hover:text-slate-400">
                                Stack trace
                              </summary>
                              <pre className="mt-1 text-xs text-slate-500 overflow-x-auto whitespace-pre-wrap bg-slate-800 p-2 rounded max-h-32">
                                {job.stacktrace}
                              </pre>
                            </details>
                          )}
                        </div>
                        <div className="flex gap-2 shrink-0">
                          <button
                            onClick={() => retryJob(job.id)}
                            className="px-2 py-1 text-xs bg-indigo-600 hover:bg-indigo-500 text-white rounded transition-colors"
                          >
                            Retry
                          </button>
                          <button
                            onClick={() => removeJob(job.id)}
                            className="px-2 py-1 text-xs bg-slate-700 hover:bg-slate-600 text-slate-300 rounded transition-colors"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="p-4 border-t border-slate-700 flex justify-between">
              <button
                onClick={async () => {
                  if (confirm("Clear all failed jobs? This cannot be undone.")) {
                    try {
                      await fetch(`${API_URL}/api/system/failed-jobs`, { method: "DELETE" });
                      setFailedJobs([]);
                    } catch (error) {
                      console.error("Failed to clear failed jobs:", error);
                    }
                  }
                }}
                className="px-4 py-2 bg-red-600/20 hover:bg-red-600/30 text-red-400 rounded-lg transition-colors"
              >
                Clear All Failed Jobs
              </button>
              <button
                onClick={() => setShowFailedJobsModal(false)}
                className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-white rounded-lg transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
