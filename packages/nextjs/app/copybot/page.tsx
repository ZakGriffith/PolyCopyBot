"use client";

import { useEffect, useState } from "react";
import { DashboardHeader } from "./_components/DashboardHeader";
import { CopyBotNavigation } from "./_components/Navigation";
import { RealtimeStatsCard } from "./_components/RealtimeStatsCard";
import { RecentTradesTable } from "./_components/RecentTradesTable";
import { StatsCards } from "./_components/StatsCards";
import { useCopyBotStore } from "./_store";

function BackendDisconnectedBanner() {
  const { backendConnected, lastBackendResponse } = useCopyBotStore();

  if (backendConnected) return null;

  const ago = lastBackendResponse ? Math.round((Date.now() - lastBackendResponse) / 1000) : null;

  return (
    <div className="relative mb-4 rounded-lg border border-red-500/50 bg-red-950/80 px-5 py-4 shadow-lg shadow-red-900/20">
      <div className="flex items-center gap-3">
        <span className="relative flex h-3 w-3 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75" />
          <span className="relative inline-flex h-3 w-3 rounded-full bg-red-500" />
        </span>
        <div>
          <p className="text-sm font-semibold text-red-300">Backend Disconnected</p>
          <p className="text-xs text-red-400/80">
            Cannot reach the backend API. The bot may be stopped or crashing.
            {ago !== null && ` Last response ${ago}s ago.`}
          </p>
        </div>
      </div>
    </div>
  );
}

export default function CopyBotDashboard() {
  const { fetchStatus, fetchAddresses } = useCopyBotStore();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    fetchStatus();
    fetchAddresses();

    // Poll for updates every 10 seconds
    const interval = setInterval(() => {
      fetchStatus();
      fetchAddresses(); // Also refresh addresses to get updated stats
    }, 10000);

    return () => clearInterval(interval);
  }, [fetchStatus, fetchAddresses]);

  if (!mounted) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 flex items-center justify-center">
        <div className="animate-pulse text-indigo-400">Loading...</div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900">
      <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0icmdiYSgyNTUsMjU1LDI1NSwwLjAzKSIgc3Ryb2tlLXdpZHRoPSIxIi8+PC9wYXR0ZXJuPjwvZGVmcz48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSJ1cmwoI2dyaWQpIi8+PC9zdmc+')] opacity-50" />

      <div className="relative w-full px-6 py-8">
        <BackendDisconnectedBanner />
        <DashboardHeader />

        <div className="mt-6">
          <CopyBotNavigation />
        </div>

        <div className="mt-4">
          <StatsCards />
        </div>

        <div className="mt-4">
          <RealtimeStatsCard />
        </div>

        <div className="mt-8">
          <RecentTradesTable />
        </div>
      </div>
    </div>
  );
}
