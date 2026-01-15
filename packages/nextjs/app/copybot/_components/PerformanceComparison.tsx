"use client";

import { useState, useEffect } from "react";
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  Cell,
  PieChart,
  Pie,
} from "recharts";
import { ArrowPathIcon, ExclamationTriangleIcon, CheckCircleIcon } from "@heroicons/react/24/outline";

import { API_URL } from "../_utils/apiUrl";

interface AddressComparison {
  address: {
    id: string;
    address: string;
    label: string | null;
    proxyWallet: string | null;
    isEnabled: boolean;
  };
  whale: {
    totalObserved: number;
    tradesWithPrice: number;
    estimatedPnl: number;
    buyCount: number;
    sellCount: number;
    buyWinRate: number;
    sellWinRate: number;
  };
  us: {
    executedCount: number;
    matchedCount: number;
    failedCount: number;
    skippedCount: number;
    positionsCount: number;
    openPositions: number;
    realizedPnl: number;
    unrealizedPnl: number;
    totalPnl: number;
    totalInvested: number;
  };
  missed: {
    skippedByReason: Record<string, number>;
    profitableSkipped: number;
    missedProfitValue: number;
  };
  copyEfficiency: {
    executionRate: number;
    pnlDifference: number;
  };
}

interface PerformanceData {
  aggregate: {
    totalAddresses: number;
    totalWhaleObserved: number;
    totalOurExecuted: number;
    totalWhaleEstimatedPnl: number;
    totalOurPnl: number;
    totalMissedProfit: number;
    overallExecutionRate: number;
  };
  addresses: AddressComparison[];
}

const formatUsd = (value: number) => {
  const sign = value >= 0 ? "+" : "";
  return `${sign}$${value.toFixed(2)}`;
};

const formatPercent = (value: number) => `${value.toFixed(1)}%`;

export function PerformanceComparison() {
  const [data, setData] = useState<PerformanceData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);

  const fetchData = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch(`${API_URL}/api/addresses/performance-comparison`);
      const result = await response.json();
      if (result.success) {
        setData(result.data);
      } else {
        setError(result.error || "Failed to load data");
      }
    } catch (err) {
      setError("Network error loading performance data");
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  if (isLoading) {
    return (
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
        <div className="flex items-center justify-center py-12">
          <div className="animate-spin w-8 h-8 border-2 border-indigo-500 border-t-transparent rounded-full" />
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
        <div className="text-red-400 text-center py-8">{error || "No data available"}</div>
      </div>
    );
  }

  // Prepare chart data
  const pnlComparisonData = data.addresses.map((addr) => ({
    name: addr.address.label || addr.address.address.slice(0, 10) + "...",
    fullName: addr.address.label || addr.address.address,
    whalePnl: parseFloat(addr.whale.estimatedPnl.toFixed(2)),
    ourPnl: parseFloat(addr.us.totalPnl.toFixed(2)),
    missedProfit: parseFloat(addr.missed.missedProfitValue.toFixed(2)),
    id: addr.address.id,
  }));

  const executionData = data.addresses.map((addr) => ({
    name: addr.address.label || addr.address.address.slice(0, 10) + "...",
    observed: addr.whale.totalObserved,
    executed: addr.us.matchedCount,
    skipped: addr.us.skippedCount,
    failed: addr.us.failedCount,
    id: addr.address.id,
  }));

  const selectedData = selectedAddress
    ? data.addresses.find((a) => a.address.id === selectedAddress)
    : null;

  // Aggregate skip reasons across all addresses
  const allSkipReasons: Record<string, number> = {};
  data.addresses.forEach((addr) => {
    Object.entries(addr.missed.skippedByReason).forEach(([reason, count]) => {
      allSkipReasons[reason] = (allSkipReasons[reason] || 0) + count;
    });
  });

  const skipReasonData = Object.entries(allSkipReasons)
    .map(([name, value]) => ({ name: name.replace(/_/g, " "), value }))
    .sort((a, b) => b.value - a.value);

  const COLORS = ["#f59e0b", "#ef4444", "#8b5cf6", "#06b6d4", "#10b981"];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h2 className="text-xl font-bold text-white">Performance Comparison</h2>
        <button
          onClick={fetchData}
          disabled={isLoading}
          className="btn btn-sm btn-ghost text-slate-400 hover:text-indigo-400"
        >
          <ArrowPathIcon className={`h-4 w-4 ${isLoading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* Aggregate Stats */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-slate-800/50 rounded-lg p-4">
          <div className="text-slate-400 text-sm">Whale Est. P/L</div>
          <div className={`text-xl font-bold ${data.aggregate.totalWhaleEstimatedPnl >= 0 ? "text-emerald-400" : "text-red-400"}`}>
            {formatUsd(data.aggregate.totalWhaleEstimatedPnl)}
          </div>
        </div>
        <div className="bg-slate-800/50 rounded-lg p-4">
          <div className="text-slate-400 text-sm">Our P/L</div>
          <div className={`text-xl font-bold ${data.aggregate.totalOurPnl >= 0 ? "text-emerald-400" : "text-red-400"}`}>
            {formatUsd(data.aggregate.totalOurPnl)}
          </div>
        </div>
        <div className="bg-slate-800/50 rounded-lg p-4">
          <div className="text-slate-400 text-sm">Missed Profit</div>
          <div className="text-xl font-bold text-amber-400">
            ${data.aggregate.totalMissedProfit.toFixed(2)}
          </div>
        </div>
        <div className="bg-slate-800/50 rounded-lg p-4">
          <div className="text-slate-400 text-sm">Execution Rate</div>
          <div className="text-xl font-bold text-indigo-400">
            {formatPercent(data.aggregate.overallExecutionRate)}
          </div>
        </div>
      </div>

      {/* P/L Comparison Chart */}
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
        <h3 className="text-lg font-semibold text-white mb-4">P/L Comparison by Address</h3>
        <ResponsiveContainer width="100%" height={300}>
          <BarChart data={pnlComparisonData} margin={{ top: 20, right: 30, left: 20, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
            <XAxis dataKey="name" stroke="#9ca3af" tick={{ fill: "#9ca3af", fontSize: 12 }} />
            <YAxis stroke="#9ca3af" tick={{ fill: "#9ca3af" }} tickFormatter={(v) => `$${v}`} />
            <Tooltip
              contentStyle={{ backgroundColor: "#1e293b", border: "1px solid #475569", borderRadius: "8px" }}
              labelStyle={{ color: "#f1f5f9" }}
              formatter={(value: number, name: string) => [formatUsd(value), name]}
            />
            <Legend />
            <Bar dataKey="whalePnl" name="Whale Est. P/L" fill="#06b6d4" radius={[4, 4, 0, 0]} />
            <Bar dataKey="ourPnl" name="Our P/L" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
            <Bar dataKey="missedProfit" name="Missed Profit" fill="#f59e0b" radius={[4, 4, 0, 0]} />
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* Execution Breakdown Chart */}
      <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
        <h3 className="text-lg font-semibold text-white mb-4">Trade Execution Breakdown</h3>
        <ResponsiveContainer width="100%" height={300}>
          <BarChart data={executionData} margin={{ top: 20, right: 30, left: 20, bottom: 5 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#374151" />
            <XAxis dataKey="name" stroke="#9ca3af" tick={{ fill: "#9ca3af", fontSize: 12 }} />
            <YAxis stroke="#9ca3af" tick={{ fill: "#9ca3af" }} />
            <Tooltip
              contentStyle={{ backgroundColor: "#1e293b", border: "1px solid #475569", borderRadius: "8px" }}
              labelStyle={{ color: "#f1f5f9" }}
            />
            <Legend />
            <Bar dataKey="observed" name="Observed" stackId="a" fill="#3b82f6" />
            <Bar dataKey="executed" name="Executed" stackId="b" fill="#10b981" />
            <Bar dataKey="skipped" name="Skipped" stackId="b" fill="#f59e0b" />
            <Bar dataKey="failed" name="Failed" stackId="b" fill="#ef4444" />
          </BarChart>
        </ResponsiveContainer>
      </div>

      {/* Skip Reasons Breakdown */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
          <h3 className="text-lg font-semibold text-white mb-4">Why Trades Are Skipped</h3>
          {skipReasonData.length > 0 ? (
            <div className="space-y-3">
              {skipReasonData.map((reason, idx) => (
                <div key={reason.name} className="flex items-center gap-3">
                  <div
                    className="w-3 h-3 rounded-full"
                    style={{ backgroundColor: COLORS[idx % COLORS.length] }}
                  />
                  <div className="flex-1">
                    <div className="flex justify-between text-sm">
                      <span className="text-slate-300">{reason.name}</span>
                      <span className="text-slate-400 font-mono">{reason.value}</span>
                    </div>
                    <div className="mt-1 h-2 bg-slate-700 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${(reason.value / Math.max(...skipReasonData.map((r) => r.value))) * 100}%`,
                          backgroundColor: COLORS[idx % COLORS.length],
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-slate-500 text-center py-8">No skipped trades</div>
          )}
        </div>

        {/* Address Details */}
        <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
          <h3 className="text-lg font-semibold text-white mb-4">Address Details</h3>
          <div className="space-y-2 max-h-[300px] overflow-y-auto">
            {data.addresses.map((addr) => (
              <button
                key={addr.address.id}
                onClick={() => setSelectedAddress(selectedAddress === addr.address.id ? null : addr.address.id)}
                className={`w-full text-left p-3 rounded-lg transition-colors ${
                  selectedAddress === addr.address.id
                    ? "bg-indigo-500/20 border border-indigo-500/50"
                    : "bg-slate-800/50 hover:bg-slate-700/50"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-white font-medium">
                      {addr.address.label || addr.address.address.slice(0, 16) + "..."}
                    </div>
                    <div className="text-xs text-slate-400">
                      {addr.whale.totalObserved} trades | {formatPercent(addr.copyEfficiency.executionRate)} exec rate
                    </div>
                  </div>
                  <div className="text-right">
                    <div className={addr.us.totalPnl >= 0 ? "text-emerald-400" : "text-red-400"}>
                      {formatUsd(addr.us.totalPnl)}
                    </div>
                    <div className="text-xs text-slate-400">
                      vs whale {formatUsd(addr.whale.estimatedPnl)}
                    </div>
                  </div>
                </div>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Selected Address Details */}
      {selectedData && (
        <div className="bg-slate-900/50 backdrop-blur border border-indigo-500/30 rounded-xl p-6">
          <h3 className="text-lg font-semibold text-white mb-4">
            {selectedData.address.label || selectedData.address.address} - Detailed Analysis
          </h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
            <div>
              <div className="text-slate-400 text-sm">Whale BUY Win Rate</div>
              <div className="text-lg font-bold text-cyan-400">
                {formatPercent(selectedData.whale.buyWinRate)}
              </div>
            </div>
            <div>
              <div className="text-slate-400 text-sm">Whale SELL Win Rate</div>
              <div className="text-lg font-bold text-emerald-400">
                {formatPercent(selectedData.whale.sellWinRate)}
              </div>
            </div>
            <div>
              <div className="text-slate-400 text-sm">Our Realized P/L</div>
              <div className={`text-lg font-bold ${selectedData.us.realizedPnl >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                {formatUsd(selectedData.us.realizedPnl)}
              </div>
            </div>
            <div>
              <div className="text-slate-400 text-sm">Our Unrealized P/L</div>
              <div className={`text-lg font-bold ${selectedData.us.unrealizedPnl >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                {formatUsd(selectedData.us.unrealizedPnl)}
              </div>
            </div>
          </div>

          {/* What We're Missing */}
          {selectedData.missed.profitableSkipped > 0 && (
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-4">
              <div className="flex items-center gap-2 text-amber-400 mb-2">
                <ExclamationTriangleIcon className="h-5 w-5" />
                <span className="font-semibold">Missed Opportunities</span>
              </div>
              <p className="text-slate-300 text-sm">
                We skipped <span className="font-bold text-amber-400">{selectedData.missed.profitableSkipped}</span> trades
                that would have been profitable, missing approximately{" "}
                <span className="font-bold text-amber-400">${selectedData.missed.missedProfitValue.toFixed(2)}</span> in profit.
              </p>
              <div className="mt-2 text-xs text-slate-400">
                Top skip reasons:{" "}
                {Object.entries(selectedData.missed.skippedByReason)
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 3)
                  .map(([reason, count]) => `${reason.replace(/_/g, " ")} (${count})`)
                  .join(", ")}
              </div>
            </div>
          )}

          {/* Success indicator */}
          {selectedData.us.totalPnl > 0 && selectedData.copyEfficiency.executionRate > 50 && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-4 mt-4">
              <div className="flex items-center gap-2 text-emerald-400">
                <CheckCircleIcon className="h-5 w-5" />
                <span className="font-semibold">Good Performance</span>
              </div>
              <p className="text-slate-300 text-sm mt-1">
                This address is profitable with a {formatPercent(selectedData.copyEfficiency.executionRate)} execution rate.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
