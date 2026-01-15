"use client";

import { useState } from "react";

interface ReconciliationResult {
  timestamp: string;
  onChainPositions: number;
  databasePositions: number;
  matched: number;
  missingInDb: Array<{
    title: string;
    outcome: string;
    onChainShares?: number;
    onChainValue?: number;
    issue: string;
  }>;
  missingOnChain: Array<{
    title: string;
    outcome: string;
    databaseShares?: number;
    issue: string;
  }>;
  summary: {
    onChainValue: number;
    databaseValue: number;
    walletBalance: number;
    totalOnChain: number;
    totalDatabase: number;
    discrepancy: number;
  };
}

export function ReconciliationCard() {
  const [isLoading, setIsLoading] = useState(false);
  const [isFixing, setIsFixing] = useState(false);
  const [result, setResult] = useState<ReconciliationResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastCheck, setLastCheck] = useState<Date | null>(null);

  const runReconciliation = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch("http://localhost:3001/api/system/reconcile");
      const data = await response.json();
      if (data.success) {
        setResult(data.data);
        setLastCheck(new Date());
      } else {
        setError(data.error || "Failed to run reconciliation");
      }
    } catch (err) {
      setError("Failed to connect to backend");
    } finally {
      setIsLoading(false);
    }
  };

  const autoFix = async () => {
    setIsFixing(true);
    setError(null);
    try {
      const response = await fetch("http://localhost:3001/api/system/reconcile/fix", {
        method: "POST",
      });
      const data = await response.json();
      if (data.success) {
        setResult(data.data.reconciliation);
        setLastCheck(new Date());
        // Show success message
        alert(`Fixed: Imported ${data.data.fixes.imported} positions, closed ${data.data.fixes.closed} stale positions`);
      } else {
        setError(data.error || "Failed to fix discrepancies");
      }
    } catch (err) {
      setError("Failed to connect to backend");
    } finally {
      setIsFixing(false);
    }
  };

  const hasIssues = result && (result.missingInDb.length > 0 || result.missingOnChain.length > 0);
  const isHealthy = result && result.missingInDb.length === 0 && result.missingOnChain.length === 0;

  return (
    <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          <span className="text-lg">🔄</span>
          <h3 className="text-white font-semibold">Data Reconciliation</h3>
          {result && (
            <span
              className={`px-2 py-0.5 rounded text-xs font-medium ${
                isHealthy
                  ? "bg-emerald-500/20 text-emerald-400"
                  : "bg-amber-500/20 text-amber-400"
              }`}
            >
              {isHealthy ? "✓ Synced" : `⚠ ${result.missingInDb.length + result.missingOnChain.length} issues`}
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <button
            onClick={runReconciliation}
            disabled={isLoading}
            className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-600 text-white text-sm rounded-lg transition-colors"
          >
            {isLoading ? "Checking..." : "Check Sync"}
          </button>
          {hasIssues && (
            <button
              onClick={autoFix}
              disabled={isFixing}
              className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 disabled:bg-slate-600 text-white text-sm rounded-lg transition-colors"
            >
              {isFixing ? "Fixing..." : "Auto-Fix"}
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-sm">
          {error}
        </div>
      )}

      {!result && !isLoading && (
        <div className="text-slate-400 text-sm">
          Click "Check Sync" to compare database with actual Polymarket holdings
        </div>
      )}

      {result && (
        <div className="space-y-4">
          {/* Summary */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="bg-slate-800/50 rounded-lg p-3">
              <div className="text-slate-400 text-xs">On-Chain Total</div>
              <div className="text-emerald-400 font-mono font-bold">
                ${result.summary.totalOnChain.toFixed(2)}
              </div>
            </div>
            <div className="bg-slate-800/50 rounded-lg p-3">
              <div className="text-slate-400 text-xs">Database Total</div>
              <div className="text-cyan-400 font-mono font-bold">
                ${result.summary.totalDatabase.toFixed(2)}
              </div>
            </div>
            <div className="bg-slate-800/50 rounded-lg p-3">
              <div className="text-slate-400 text-xs">Wallet USDC</div>
              <div className="text-white font-mono font-bold">
                ${result.summary.walletBalance.toFixed(2)}
              </div>
            </div>
            <div className="bg-slate-800/50 rounded-lg p-3">
              <div className="text-slate-400 text-xs">Discrepancy</div>
              <div
                className={`font-mono font-bold ${
                  Math.abs(result.summary.discrepancy) < 1
                    ? "text-emerald-400"
                    : "text-amber-400"
                }`}
              >
                ${result.summary.discrepancy.toFixed(2)}
              </div>
            </div>
          </div>

          {/* Position Counts */}
          <div className="flex gap-4 text-sm">
            <div>
              <span className="text-slate-400">On-chain:</span>{" "}
              <span className="text-white">{result.onChainPositions}</span>
            </div>
            <div>
              <span className="text-slate-400">Database:</span>{" "}
              <span className="text-white">{result.databasePositions}</span>
            </div>
            <div>
              <span className="text-slate-400">Matched:</span>{" "}
              <span className="text-emerald-400">{result.matched}</span>
            </div>
          </div>

          {/* Issues */}
          {result.missingInDb.length > 0 && (
            <div className="mt-3">
              <div className="text-amber-400 text-sm font-medium mb-2">
                ⚠ Missing in Database ({result.missingInDb.length})
              </div>
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {result.missingInDb.map((item, i) => (
                  <div key={i} className="text-xs text-slate-300 bg-slate-800/30 px-2 py-1 rounded">
                    {item.title.slice(0, 40)}... - {item.outcome} (~${item.onChainValue?.toFixed(2)})
                  </div>
                ))}
              </div>
            </div>
          )}

          {result.missingOnChain.length > 0 && (
            <div className="mt-3">
              <div className="text-orange-400 text-sm font-medium mb-2">
                ⚠ Not on Polymarket ({result.missingOnChain.length}) - likely resolved
              </div>
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {result.missingOnChain.slice(0, 5).map((item, i) => (
                  <div key={i} className="text-xs text-slate-300 bg-slate-800/30 px-2 py-1 rounded">
                    {item.title.slice(0, 40)}... - {item.outcome}
                  </div>
                ))}
                {result.missingOnChain.length > 5 && (
                  <div className="text-xs text-slate-500">
                    ...and {result.missingOnChain.length - 5} more
                  </div>
                )}
              </div>
            </div>
          )}

          {lastCheck && (
            <div className="text-xs text-slate-500 mt-2">
              Last checked: {lastCheck.toLocaleTimeString()}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
