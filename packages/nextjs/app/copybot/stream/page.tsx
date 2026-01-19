 "use client";

 import { useEffect, useMemo, useState } from "react";
 import Link from "next/link";

 import { API_URL } from "../_utils/apiUrl";

interface StreamTrade {
  id: string;
  marketId: string;
  assetId: string;
  side: string;
  price: string;
  size: string;
  executedAt: string;
  receivedAt: string;
  trader?: string | null;
  maker?: string | null;
  taker?: string | null;
  matchedWatchedAddress?: {
    id: string;
    address: string;
    label: string | null;
    proxyWallet: string | null;
  } | null;
  rawData?: Record<string, unknown>;
}

export default function StreamTradesPage() {
  const [trades, setTrades] = useState<StreamTrade[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [showRawData, setShowRawData] = useState(false);
  const [expandedTradeId, setExpandedTradeId] = useState<string | null>(null);

   const fetchTrades = async () => {
     setIsLoading(true);
     try {
       const res = await fetch(`${API_URL}/api/system/trade-stream/events?limit=100`);
       const data = await res.json();
       if (data.success) {
         setTrades(data.data);
       }
     } catch (error) {
       console.error("Failed to fetch stream trades:", error);
     } finally {
       setIsLoading(false);
     }
   };

   useEffect(() => {
     fetchTrades();
   }, []);

   useEffect(() => {
     if (!autoRefresh) return;
     const interval = setInterval(() => {
       fetchTrades();
     }, 5000);
     return () => clearInterval(interval);
   }, [autoRefresh]);

   const latencyStats = useMemo(() => {
     const latencies = trades
       .map((trade) => {
         if (!trade.receivedAt || !trade.executedAt) return null;
         const received = new Date(trade.receivedAt).getTime();
         const executed = new Date(trade.executedAt).getTime();
         if (!Number.isFinite(received) || !Number.isFinite(executed)) return null;
         return received - executed;
       })
       .filter((v): v is number => v != null && Number.isFinite(v));

     if (!latencies.length) {
       return { count: 0, avgMs: null, p50Ms: null, p90Ms: null };
     }

     const sorted = [...latencies].sort((a, b) => a - b);
     const avgMs = Math.round(sorted.reduce((sum, v) => sum + v, 0) / sorted.length);
     const pick = (p: number) => {
       const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
       return sorted[idx] ?? null;
     };

     return {
       count: sorted.length,
       avgMs,
       p50Ms: pick(0.5),
       p90Ms: pick(0.9),
     };
   }, [trades]);

   const watchedTrades = useMemo(
     () => trades.filter((trade) => trade.matchedWatchedAddress),
     [trades]
   );
   const tradesWithTrader = useMemo(
     () =>
       trades.filter((trade) => trade.trader || trade.taker || trade.maker),
     [trades]
   );

   const formatLatency = (trade: StreamTrade) => {
     if (!trade.receivedAt || !trade.executedAt) return "—";
     const received = new Date(trade.receivedAt).getTime();
     const executed = new Date(trade.executedAt).getTime();
     if (!Number.isFinite(received) || !Number.isFinite(executed)) return "—";
     const ms = received - executed;
     return `${Math.round(ms)}ms`;
   };

   return (
     <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900">
       <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0icmdiYSgyNTUsMjU1LDI1NSwwLjAzKSIgc3Ryb2tlLXdpZHRoPSIxIi8+PC9wYXR0ZXJuPjwvZGVmcz48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSJ1cmwoI2dyaWQpIi8+PC9zdmc+')] opacity-50" />

       <div className="relative max-w-7xl mx-auto px-4 py-8">
         <div className="flex items-center gap-4 mb-6">
           <Link
             href="/copybot"
             className="p-2 rounded-lg bg-slate-800/50 border border-slate-700/50 text-slate-400 hover:text-white transition-colors"
           >
             <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
               <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
             </svg>
           </Link>
           <div>
             <h1 className="text-2xl font-bold text-white">Trade Stream</h1>
             <p className="text-slate-400 text-sm">
               Observed trades captured via realtime websocket
             </p>
           </div>
         </div>

        <div className="grid grid-cols-2 md:grid-cols-6 gap-4 mb-6">
           <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
             <div className="text-slate-400 text-sm mb-1">Stream Trades</div>
             <div className="text-2xl font-bold text-white">{trades.length}</div>
             <div className="text-xs text-slate-500 mt-1">recent stream trades</div>
           </div>
           <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
             <div className="text-slate-400 text-sm mb-1">Watched Matches</div>
             <div className="text-2xl font-bold text-emerald-400">{watchedTrades.length}</div>
             <div className="text-xs text-slate-500 mt-1">matched whales</div>
           </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
            <div className="text-slate-400 text-sm mb-1">Trader IDs</div>
            <div className="text-2xl font-bold text-white">{tradesWithTrader.length}</div>
            <div className="text-xs text-slate-500 mt-1">has trader field</div>
          </div>
           <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
             <div className="text-slate-400 text-sm mb-1">Avg Latency</div>
             <div className="text-2xl font-bold text-indigo-400">
               {latencyStats.avgMs != null ? `${latencyStats.avgMs}ms` : "—"}
             </div>
             <div className="text-xs text-slate-500 mt-1">stream → observed</div>
           </div>
           <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
             <div className="text-slate-400 text-sm mb-1">P50 Latency</div>
             <div className="text-2xl font-bold text-emerald-400">
               {latencyStats.p50Ms != null ? `${latencyStats.p50Ms}ms` : "—"}
             </div>
             <div className="text-xs text-slate-500 mt-1">median</div>
           </div>
           <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-4">
             <div className="text-slate-400 text-sm mb-1">P90 Latency</div>
             <div className="text-2xl font-bold text-amber-400">
               {latencyStats.p90Ms != null ? `${latencyStats.p90Ms}ms` : "—"}
             </div>
             <div className="text-xs text-slate-500 mt-1">upper tail</div>
           </div>
         </div>

        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="text-sm text-slate-400">Auto-refresh</span>
              <button
                onClick={() => setAutoRefresh((prev) => !prev)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  autoRefresh
                    ? "bg-emerald-500/20 border border-emerald-500/40 text-emerald-300"
                    : "bg-slate-800/50 border border-slate-700/50 text-slate-400 hover:text-white"
                }`}
              >
                {autoRefresh ? "On" : "Off"}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm text-slate-400">Show Raw JSON</span>
              <button
                onClick={() => setShowRawData((prev) => !prev)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  showRawData
                    ? "bg-indigo-500/20 border border-indigo-500/40 text-indigo-300"
                    : "bg-slate-800/50 border border-slate-700/50 text-slate-400 hover:text-white"
                }`}
              >
                {showRawData ? "On" : "Off"}
              </button>
            </div>
          </div>
          <div className="text-xs text-slate-500">
            Click any row to expand raw data
          </div>
        </div>

         {/* Raw Data Fields Overview */}
        {trades.length > 0 && trades[0]?.rawData && (
          <div className="bg-slate-900/50 backdrop-blur border border-amber-500/30 rounded-xl p-4 mb-6">
            <h3 className="text-sm font-semibold text-amber-400 mb-2">
              Available Fields in Raw Stream Data
            </h3>
            <div className="flex flex-wrap gap-2">
              {Object.keys(trades[0].rawData).map((key) => (
                <span
                  key={key}
                  className="px-2 py-1 bg-slate-800/80 rounded text-xs font-mono text-slate-300"
                >
                  {key}: <span className="text-amber-300">{typeof trades[0].rawData?.[key]}</span>
                </span>
              ))}
            </div>
            <div className="mt-3 text-xs text-slate-500">
              Note: &quot;trader&quot;, &quot;taker&quot;, and &quot;maker&quot; fields are often null/missing in the stream.
              Click any row below or toggle &quot;Show Raw JSON&quot; to see full data.
            </div>
          </div>
        )}

       <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-700/50">
            <h2 className="text-lg font-semibold text-white">Watched Stream Trades</h2>
          </div>

          {isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
            </div>
          ) : watchedTrades.length === 0 ? (
            <div className="p-8 text-center text-slate-500">
              No watched trades observed in the stream yet
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-800/50 text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-left">Stream Time</th>
                    <th className="px-4 py-3 text-left">Watched</th>
                    <th className="px-4 py-3 text-left">Market</th>
                    <th className="px-4 py-3 text-center">Side</th>
                    <th className="px-4 py-3 text-right">Size</th>
                    <th className="px-4 py-3 text-right">Price</th>
                    <th className="px-4 py-3 text-right">Stream Lag</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/50">
                  {watchedTrades.map((trade) => (
                    <tr key={trade.id} className="hover:bg-slate-800/30">
                      <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                        {trade.receivedAt
                          ? new Date(trade.receivedAt).toLocaleString()
                          : "—"}
                      </td>
                      <td className="px-4 py-3">
                        <span className="text-slate-300 font-mono text-xs">
                          {trade.matchedWatchedAddress?.label ||
                            (trade.matchedWatchedAddress?.address
                              ? `${trade.matchedWatchedAddress.address.slice(0, 6)}...${trade.matchedWatchedAddress.address.slice(-4)}`
                              : "—")}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <div className="max-w-[250px] truncate text-white">
                          {trade.marketId}
                        </div>
                        <div className="text-xs text-slate-500">
                          {trade.assetId}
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
                        {parseFloat(trade.size).toFixed(4)}
                      </td>
                      <td className="px-4 py-3 text-right text-white font-mono">
                        ${parseFloat(trade.price).toFixed(4)}
                      </td>
                      <td className="px-4 py-3 text-right text-slate-400 font-mono">
                        {formatLatency(trade)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl overflow-hidden mt-6">
          <div className="p-4 border-b border-slate-700/50">
            <h2 className="text-lg font-semibold text-white">All Stream Trades</h2>
          </div>

          {isLoading ? (
            <div className="p-8 text-center">
              <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
            </div>
          ) : trades.length === 0 ? (
            <div className="p-8 text-center text-slate-500">
              No stream trades observed yet
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-800/50 text-slate-400">
                  <tr>
                    <th className="px-4 py-3 text-left">Time</th>
                    <th className="px-4 py-3 text-left">Trader</th>
                    <th className="px-4 py-3 text-left">Market</th>
                    <th className="px-4 py-3 text-center">Side</th>
                    <th className="px-4 py-3 text-right">Size</th>
                    <th className="px-4 py-3 text-right">Price</th>
                    <th className="px-4 py-3 text-right">Stream Lag</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-700/50">
                  {trades.map((trade) => (
                    <>
                      <tr 
                        key={trade.id} 
                        className="hover:bg-slate-800/30 cursor-pointer"
                        onClick={() => setExpandedTradeId(expandedTradeId === trade.id ? null : trade.id)}
                      >
                        <td className="px-4 py-3 text-slate-400 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <span className={`transition-transform ${expandedTradeId === trade.id ? "rotate-90" : ""}`}>
                              ▶
                            </span>
                            <div>
                              <div>{trade.receivedAt ? new Date(trade.receivedAt).toLocaleString() : "—"}</div>
                              <div className="text-xs text-slate-500">
                                exec: {trade.executedAt ? new Date(trade.executedAt).toLocaleTimeString() : "—"}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span className="text-slate-300 font-mono text-xs">
                            {trade.trader
                              ? `${trade.trader.slice(0, 6)}...${trade.trader.slice(-4)}`
                              : trade.taker
                              ? `${trade.taker.slice(0, 6)}...${trade.taker.slice(-4)}`
                              : trade.maker
                              ? `${trade.maker.slice(0, 6)}...${trade.maker.slice(-4)}`
                              : "—"}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="max-w-[250px] truncate text-white">
                            {trade.marketId}
                          </div>
                          <div className="text-xs text-slate-500">
                            {trade.assetId}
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
                          {parseFloat(trade.size).toFixed(4)}
                        </td>
                        <td className="px-4 py-3 text-right text-white font-mono">
                          ${parseFloat(trade.price).toFixed(4)}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-400 font-mono">
                          {formatLatency(trade)}
                        </td>
                      </tr>
                      {(expandedTradeId === trade.id || showRawData) && trade.rawData && (
                        <tr key={`${trade.id}-raw`} className="bg-slate-950/50">
                          <td colSpan={7} className="px-4 py-3">
                            <div className="text-xs text-slate-400 mb-1 font-medium">Raw WebSocket Data:</div>
                            <pre className="text-xs text-slate-300 bg-slate-900/80 p-3 rounded-lg overflow-x-auto font-mono">
                              {JSON.stringify(trade.rawData, null, 2)}
                            </pre>
                          </td>
                        </tr>
                      )}
                    </>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
       </div>
     </div>
   );
 }
