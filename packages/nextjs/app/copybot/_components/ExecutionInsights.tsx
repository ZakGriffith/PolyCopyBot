"use client";

import { useEffect, useState } from "react";
import { API_URL } from "../_utils/apiUrl";

type ExecutionQuality = {
  windowDays: number;
  tradesConsidered: number;
  wins: number;
  losses: number;
  avgRealizedPnl: number;
  latency: { samples: number; pearsonCorr: number | null; avgMs: number | null };
  slippage: { samples: number; pearsonCorr: number | null; avgPct: number | null };
};

type MarketBreakdownRow = {
  marketType: string;
  expiryBucket: string;
  realizedPnl: number;
  unrealizedPnl: number;
  totalPnl: number;
  totalCost: number;
  positions: number;
};

export function ExecutionInsights() {
  const [quality, setQuality] = useState<ExecutionQuality | null>(null);
  const [breakdown, setBreakdown] = useState<MarketBreakdownRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const run = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const [qRes, bRes] = await Promise.all([
          fetch(`${API_URL}/api/system/analytics/execution-quality?days=7`),
          fetch(`${API_URL}/api/system/analytics/market-breakdown?days=7`),
        ]);
        const qJson = await qRes.json();
        const bJson = await bRes.json();
        if (qJson.success) setQuality(qJson.data);
        if (bJson.success) setBreakdown(bJson.data.breakdown || []);
      } catch {
        setError("Failed to load analytics");
      } finally {
        setIsLoading(false);
      }
    };
    run();
  }, []);

  if (isLoading) {
    return (
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
        <div className="flex items-center justify-center py-8">
          <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full" />
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6 text-red-400 text-sm">
        {error}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mt-6">
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
        <h3 className="text-white font-semibold mb-3">Execution Quality (SELL/REDEEM)</h3>
        {!quality ? (
          <div className="text-slate-500 text-sm">No data.</div>
        ) : (
          <div className="space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-400">Window</span>
              <span className="text-white">{quality.windowDays}d</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Trades</span>
              <span className="text-white">{quality.tradesConsidered}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Avg realized P/L</span>
              <span className={quality.avgRealizedPnl >= 0 ? "text-emerald-400" : "text-red-400"}>
                {quality.avgRealizedPnl >= 0 ? "+" : ""}${quality.avgRealizedPnl.toFixed(4)}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="bg-slate-800/40 border border-slate-700/40 rounded-lg p-3">
                <div className="text-slate-400 text-xs mb-1">Latency corr</div>
                <div className="text-white font-mono">
                  {quality.latency.pearsonCorr === null ? "—" : quality.latency.pearsonCorr.toFixed(3)}
                </div>
                <div className="text-slate-500 text-xs">avg {quality.latency.avgMs?.toFixed(0) ?? "—"}ms</div>
              </div>
              <div className="bg-slate-800/40 border border-slate-700/40 rounded-lg p-3">
                <div className="text-slate-400 text-xs mb-1">Slippage corr</div>
                <div className="text-white font-mono">
                  {quality.slippage.pearsonCorr === null ? "—" : quality.slippage.pearsonCorr.toFixed(3)}
                </div>
                <div className="text-slate-500 text-xs">avg {quality.slippage.avgPct?.toFixed(3) ?? "—"}%</div>
              </div>
            </div>
            <div className="text-xs text-slate-500">
              Correlation is Pearson \(r\) between latency/slippage and realized P/L on SELL/REDEEM fills.
            </div>
          </div>
        )}
      </div>

      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
        <h3 className="text-white font-semibold mb-3">P/L by Market Type × Expiry</h3>
        {breakdown.length === 0 ? (
          <div className="text-slate-500 text-sm">No data.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-slate-400 text-xs">
                <tr className="border-b border-slate-700/50">
                  <th className="py-2 text-left">Type</th>
                  <th className="py-2 text-left">Expiry</th>
                  <th className="py-2 text-right">P/L</th>
                  <th className="py-2 text-right">Cost</th>
                  <th className="py-2 text-right">N</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-700/30">
                {breakdown.slice(0, 12).map((r, idx) => (
                  <tr key={`${r.marketType}-${r.expiryBucket}-${idx}`}>
                    <td className="py-2 text-white">{r.marketType}</td>
                    <td className="py-2 text-slate-300">{r.expiryBucket}</td>
                    <td
                      className={`py-2 text-right font-mono ${r.totalPnl >= 0 ? "text-emerald-400" : "text-red-400"}`}
                    >
                      {r.totalPnl >= 0 ? "+" : ""}${r.totalPnl.toFixed(2)}
                    </td>
                    <td className="py-2 text-right text-slate-300 font-mono">${r.totalCost.toFixed(2)}</td>
                    <td className="py-2 text-right text-slate-400 font-mono">{r.positions}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="text-xs text-slate-500 mt-2">
              Expiry bucket is time-to-expiry at position open: short (&lt;6h), medium (6–24h), long (&gt;24h).
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
