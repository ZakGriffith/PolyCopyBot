"use client";

import { useEffect } from "react";
import { useCopyBotStore } from "../_store";

export function RealtimeStatsCard() {
  const { realtimeStats, fetchRealtimeStats } = useCopyBotStore();

  // Poll for realtime stats every 2 seconds
  useEffect(() => {
    fetchRealtimeStats();
    const interval = setInterval(fetchRealtimeStats, 2000);
    return () => clearInterval(interval);
  }, [fetchRealtimeStats]);

  if (!realtimeStats) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
          <div className="text-sm text-slate-500">Loading API stats...</div>
        </div>
        <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
          <div className="text-sm text-slate-500">Loading trade activity...</div>
        </div>
      </div>
    );
  }

  const { apiRequests, tradeActivity, telemetry, watcher } = realtimeStats;

  // Calculate color based on utilization
  const getUtilColor = (pct: number) => {
    if (pct >= 90) return "text-red-400";
    if (pct >= 70) return "text-amber-400";
    return "text-emerald-400";
  };

  // Progress bar component
  const ProgressBar = ({ pct, color }: { pct: number; color: string }) => (
    <div className="h-1.5 bg-slate-700 rounded-full overflow-hidden mt-1">
      <div
        className={`h-full rounded-full transition-all duration-300 ${color}`}
        style={{ width: `${Math.min(pct, 100)}%` }}
      />
    </div>
  );

  const getProgressColor = (pct: number) => {
    if (pct >= 90) return "bg-red-500";
    if (pct >= 70) return "bg-amber-500";
    return "bg-emerald-500";
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {/* API Requests Card */}
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <span className="text-cyan-400">🔌</span>
            <span className="text-slate-200 font-medium">API Requests</span>
          </div>
          <span className="text-xs text-slate-500">Live • 2s</span>
        </div>

        {/* Read API */}
        <div className="mb-4">
          <div className="flex justify-between items-center mb-1">
            <span className="text-sm text-slate-400">Read API</span>
            <span className={`text-sm font-medium ${getUtilColor(apiRequests.read.utilizationPct)}`}>
              {apiRequests.read.utilizationPct}%
            </span>
          </div>
          <ProgressBar
            pct={apiRequests.read.utilizationPct}
            color={getProgressColor(apiRequests.read.utilizationPct)}
          />
          <div className="flex justify-between mt-2">
            <div className="flex gap-4">
              <div>
                <span className="font-mono text-xl text-slate-100">{apiRequests.read.lastSecond}</span>
                <span className="text-slate-500 text-sm">/s</span>
              </div>
              <div>
                <span className="font-mono text-xl text-slate-100">{apiRequests.read.lastMinute}</span>
                <span className="text-slate-500 text-sm">/min</span>
              </div>
            </div>
            <span className="text-xs text-slate-600 self-end">Limit: {apiRequests.read.limitPerSecond}/s</span>
          </div>
        </div>

        {/* Trade API */}
        <div className="mb-3">
          <div className="flex justify-between items-center mb-1">
            <span className="text-sm text-slate-400">Trade API</span>
            <span className={`text-sm font-medium ${getUtilColor(apiRequests.trade.utilizationPct)}`}>
              {apiRequests.trade.utilizationPct}%
            </span>
          </div>
          <ProgressBar
            pct={apiRequests.trade.utilizationPct}
            color={getProgressColor(apiRequests.trade.utilizationPct)}
          />
          <div className="flex justify-between mt-2">
            <div className="flex gap-4">
              <div>
                <span className="font-mono text-xl text-slate-100">{apiRequests.trade.lastSecond}</span>
                <span className="text-slate-500 text-sm">/s</span>
              </div>
              <div>
                <span className="font-mono text-xl text-slate-100">{apiRequests.trade.lastMinute}</span>
                <span className="text-slate-500 text-sm">/min</span>
              </div>
            </div>
            <span className="text-xs text-slate-600 self-end">Limit: {apiRequests.trade.limitPerSecond}/s</span>
          </div>
        </div>

        {/* Telemetry footer */}
        <div className="pt-3 border-t border-slate-700/50 flex justify-between text-xs text-slate-500">
          <span>Total: {telemetry.totalReadRequests.toLocaleString()} reads</span>
          <span>Rate limited: {telemetry.rateLimitedRead}</span>
        </div>
      </div>

      {/* Trade Activity Card */}
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <span className="text-emerald-400">📈</span>
            <span className="text-slate-200 font-medium">Trade Activity</span>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`w-2 h-2 rounded-full ${watcher.isRunning ? "bg-emerald-500 animate-pulse" : "bg-red-500"}`}
            />
            <span className="text-xs text-slate-500">
              {watcher.isRunning ? `${watcher.activeWallets} wallets` : "Stopped"}
            </span>
          </div>
        </div>

        {/* Activity metrics */}
        <div className="space-y-3">
          {/* Observed */}
          <div className="flex items-center justify-between p-2 bg-slate-800/50 rounded-lg">
            <div className="flex items-center gap-2">
              <span className="text-lg">👁️</span>
              <span className="text-sm text-slate-300">Observed</span>
            </div>
            <div className="flex items-baseline gap-3">
              <div>
                <span className="font-mono text-lg text-slate-100">{tradeActivity.observed.lastMinute}</span>
                <span className="text-slate-500 text-xs">/min</span>
              </div>
              <span className="text-slate-600 text-xs">({tradeActivity.observed.last5Minutes}/5m)</span>
            </div>
          </div>

          {/* Executed */}
          <div className="flex items-center justify-between p-2 bg-emerald-900/20 rounded-lg border border-emerald-700/30">
            <div className="flex items-center gap-2">
              <span className="text-lg">✅</span>
              <span className="text-sm text-emerald-300">Executed</span>
            </div>
            <div className="flex items-baseline gap-3">
              <div>
                <span className="font-mono text-lg text-emerald-400">{tradeActivity.executed.lastMinute}</span>
                <span className="text-emerald-600 text-xs">/min</span>
              </div>
              <span className="text-slate-600 text-xs">({tradeActivity.executed.last5Minutes}/5m)</span>
            </div>
          </div>

          {/* Skipped */}
          <div className="flex items-center justify-between p-2 bg-amber-900/20 rounded-lg border border-amber-700/30">
            <div className="flex items-center gap-2">
              <span className="text-lg">⏭️</span>
              <span className="text-sm text-amber-300">Skipped</span>
            </div>
            <div className="flex items-baseline gap-3">
              <div>
                <span className="font-mono text-lg text-amber-400">{tradeActivity.skipped.lastMinute}</span>
                <span className="text-amber-600 text-xs">/min</span>
              </div>
              <span className="text-slate-600 text-xs">({tradeActivity.skipped.last5Minutes}/5m)</span>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="pt-3 mt-3 border-t border-slate-700/50 flex justify-between text-xs text-slate-500">
          <span>Total trades: {telemetry.totalTradeRequests.toLocaleString()}</span>
          <span>Rate limited: {telemetry.rateLimitedTrade}</span>
        </div>
      </div>
    </div>
  );
}
