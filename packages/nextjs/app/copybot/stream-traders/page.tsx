 "use client";

 import { useEffect, useState } from "react";
 import Link from "next/link";
 import { API_URL } from "../_utils/apiUrl";

 type TraderRow = {
   trader: string;
   totalTrades: number;
   tradesWithPrice: number;
   buyTrades: number;
   sellTrades: number;
   buyWinRate: number;
   sellWinRate: number;
   overallWinRate: number;
   totalPnl: number;
   avgPnlPerTrade: number;
   firstSeenAt: string;
   lastSeenAt: string;
 };

 export default function StreamTradersPage() {
   const [isLoading, setIsLoading] = useState(true);
   const [traders, setTraders] = useState<TraderRow[]>([]);
   const [minTrades, setMinTrades] = useState(5);
  const [days, setDays] = useState(7);
  const [watchlist, setWatchlist] = useState<
    { id: string; trader: string; label: string | null }[]
  >([]);
  const [watchlistPerf, setWatchlistPerf] = useState<
    {
      trader: string;
      label: string | null;
      series: { date: string; pnl: number; trades: number; tradesWithPrice: number }[];
    }[]
  >([]);

   const fetchData = async () => {
     setIsLoading(true);
     try {
       const res = await fetch(
         `${API_URL}/api/trades/stream/trader-performance?days=${days}&minTrades=${minTrades}`
       );
       const data = await res.json();
       if (data.success) {
         setTraders(data.data.traders || []);
       }
     } catch (error) {
       console.error("Failed to fetch stream trader performance:", error);
     } finally {
       setIsLoading(false);
     }
   };

  const fetchWatchlist = async () => {
    try {
      const res = await fetch(`${API_URL}/api/trades/stream/watchlist`);
      const data = await res.json();
      if (data.success) {
        setWatchlist(data.data || []);
      }
    } catch (error) {
      console.error("Failed to fetch stream watchlist:", error);
    }
  };

  const fetchWatchlistPerf = async () => {
    try {
      const res = await fetch(
        `${API_URL}/api/trades/stream/watchlist/performance?days=${days}`
      );
      const data = await res.json();
      if (data.success) {
        setWatchlistPerf(data.data.traders || []);
      }
    } catch (err) {
      console.error("Failed to fetch stream watchlist performance:", err);
    }
  };

   useEffect(() => {
     fetchData();
    fetchWatchlist();
    fetchWatchlistPerf();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days, minTrades]);

   const formatPnl = (value: number) => {
     const sign = value >= 0 ? "+" : "-";
     return `${sign}$${Math.abs(value).toFixed(2)}`;
   };

  const renderSparkline = (values: number[]) => {
    if (values.length === 0) return null;
    const width = 220;
    const height = 44;
    const padding = 4;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const range = max - min || 1;
    const points = values.map((v, i) => {
      const x = padding + (i / Math.max(1, values.length - 1)) * (width - padding * 2);
      const y = padding + (1 - (v - min) / range) * (height - padding * 2);
      return `${x},${y}`;
    });
    const stroke = values[values.length - 1] >= 0 ? "#34d399" : "#f87171";
    return (
      <svg width={width} height={height} className="overflow-visible">
        <polyline
          fill="none"
          stroke={stroke}
          strokeWidth="2"
          points={points.join(" ")}
        />
      </svg>
    );
  };

  const isWatchlisted = (trader: string) =>
    watchlist.some((item) => item.trader.toLowerCase() === trader.toLowerCase());

  const addToWatchlist = async (trader: string) => {
    try {
      await fetch(`${API_URL}/api/trades/stream/watchlist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trader }),
      });
      await fetchWatchlist();
      await fetchWatchlistPerf();
    } catch (error) {
      console.error("Failed to add watchlist trader:", error);
    }
  };

  const removeFromWatchlist = async (trader: string) => {
    try {
      await fetch(`${API_URL}/api/trades/stream/watchlist/${trader}`, {
        method: "DELETE",
      });
      await fetchWatchlist();
      await fetchWatchlistPerf();
    } catch (error) {
      console.error("Failed to remove watchlist trader:", error);
    }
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
             <h1 className="text-2xl font-bold text-white">Stream Trader P/L</h1>
             <p className="text-slate-400 text-sm">
               Traders detected from the market stream (address present)
             </p>
           </div>
         </div>

        <div className="flex flex-wrap items-center gap-3 mb-6">
          <div className="flex gap-1">
            {[1, 3, 7, 30].map((value) => (
              <button
                key={value}
                onClick={() => setDays(value)}
                className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${
                  days === value
                    ? "bg-indigo-600 text-white"
                    : "bg-slate-800/50 text-slate-400 hover:text-white hover:bg-slate-700"
                }`}
              >
                {value === 1 ? "1D" : value === 3 ? "3D" : value === 7 ? "1W" : "1M"}
              </button>
            ))}
          </div>
           <label className="text-sm text-slate-400">
             Min trades
             <input
               type="number"
               min={1}
               max={500}
               value={minTrades}
               onChange={(e) => setMinTrades(Number(e.target.value))}
               className="ml-2 w-20 bg-slate-900/50 border border-slate-700/50 rounded px-2 py-1 text-slate-200"
             />
           </label>
          <button
            onClick={() => {
              fetchData();
              fetchWatchlist();
              fetchWatchlistPerf();
            }}
            className="px-3 py-1.5 rounded-lg text-sm font-medium bg-indigo-600 hover:bg-indigo-500 text-white"
          >
            Refresh
          </button>
         </div>

        <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl overflow-hidden mb-6">
          <div className="p-4 border-b border-slate-700/50">
            <h2 className="text-lg font-semibold text-white">Watchlist P/L Over Time</h2>
          </div>

          {watchlist.length === 0 ? (
            <div className="p-6 text-slate-500 text-sm">
              No watchlisted traders yet. Add from the Top Traders table below.
            </div>
          ) : watchlistPerf.length === 0 ? (
            <div className="p-6 text-slate-500 text-sm">
              No stream trades found for watchlist in this window.
            </div>
          ) : (
            <div className="divide-y divide-slate-800/60">
              {watchlistPerf.map((entry) => (
                <div key={entry.trader} className="p-4">
                  <div className="flex items-center justify-between mb-2">
                    <div className="text-slate-300 font-mono text-xs">
                      {entry.label ||
                        `${entry.trader.slice(0, 6)}...${entry.trader.slice(-4)}`}
                    </div>
                    <button
                      onClick={() => removeFromWatchlist(entry.trader)}
                      className="text-xs text-red-400 hover:text-red-300"
                    >
                      Remove
                    </button>
                  </div>
                  <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                    <div className="text-xs text-slate-500">
                      {entry.series.length} data points
                    </div>
                    <div className="flex justify-start md:justify-end">
                      {renderSparkline(entry.series.map((row) => row.pnl))}
                    </div>
                  </div>
                  <div className="overflow-x-auto mt-3">
                    <table className="w-full text-xs">
                      <thead className="text-slate-500">
                        <tr>
                          <th className="text-left py-1">Date</th>
                          <th className="text-right py-1">P/L</th>
                          <th className="text-right py-1">Trades</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/60">
                        {entry.series.map((row) => (
                          <tr key={`${entry.trader}-${row.date}`}>
                            <td className="py-1 text-slate-400">{row.date}</td>
                            <td className={`py-1 text-right ${row.pnl >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                              {formatPnl(row.pnl)}
                            </td>
                            <td className="py-1 text-right text-slate-400">{row.trades}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

         <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl overflow-hidden">
           <div className="p-4 border-b border-slate-700/50">
             <h2 className="text-lg font-semibold text-white">Top Traders</h2>
           </div>

           {isLoading ? (
             <div className="p-8 text-center">
               <div className="animate-spin w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full mx-auto" />
             </div>
           ) : traders.length === 0 ? (
             <div className="p-8 text-center text-slate-500">
               No traders match the current filters yet
             </div>
           ) : (
             <div className="overflow-x-auto">
               <table className="w-full text-sm">
                 <thead className="bg-slate-800/50 text-slate-400">
                   <tr>
                     <th className="px-4 py-3 text-left">Trader</th>
                     <th className="px-4 py-3 text-right">Trades</th>
                     <th className="px-4 py-3 text-right">Win Rate</th>
                     <th className="px-4 py-3 text-right">Total P/L</th>
                     <th className="px-4 py-3 text-right">Avg P/L</th>
                    <th className="px-4 py-3 text-right">Last Seen</th>
                    <th className="px-4 py-3 text-right">Watchlist</th>
                   </tr>
                 </thead>
                 <tbody className="divide-y divide-slate-700/50">
                   {traders.map((trader) => (
                     <tr key={trader.trader} className="hover:bg-slate-800/30">
                       <td className="px-4 py-3">
                         <span className="text-slate-300 font-mono text-xs">
                           {`${trader.trader.slice(0, 6)}...${trader.trader.slice(-4)}`}
                         </span>
                       </td>
                       <td className="px-4 py-3 text-right text-slate-200">
                         {trader.totalTrades}
                       </td>
                       <td className="px-4 py-3 text-right text-slate-200">
                         {trader.overallWinRate.toFixed(1)}%
                       </td>
                       <td className="px-4 py-3 text-right">
                         <span className={trader.totalPnl >= 0 ? "text-emerald-400" : "text-red-400"}>
                           {formatPnl(trader.totalPnl)}
                         </span>
                       </td>
                       <td className="px-4 py-3 text-right text-slate-200">
                         {formatPnl(trader.avgPnlPerTrade)}
                       </td>
                       <td className="px-4 py-3 text-right text-slate-400">
                         {new Date(trader.lastSeenAt).toLocaleString()}
                       </td>
                      <td className="px-4 py-3 text-right">
                        {isWatchlisted(trader.trader) ? (
                          <button
                            onClick={() => removeFromWatchlist(trader.trader)}
                            className="text-xs text-red-400 hover:text-red-300"
                          >
                            Remove
                          </button>
                        ) : (
                          <button
                            onClick={() => addToWatchlist(trader.trader)}
                            className="text-xs text-emerald-400 hover:text-emerald-300"
                          >
                            Add
                          </button>
                        )}
                      </td>
                     </tr>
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
