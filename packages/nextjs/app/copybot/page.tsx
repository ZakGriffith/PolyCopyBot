"use client";

import { useEffect, useState } from "react";
import { DashboardHeader } from "./_components/DashboardHeader";
import { StatsCards } from "./_components/StatsCards";
import { RecentTradesTable } from "./_components/RecentTradesTable";
import { CopyBotNavigation } from "./_components/Navigation";
import { ReconciliationCard } from "./_components/ReconciliationCard";
import { useCopyBotStore } from "./_store";

export default function CopyBotDashboard() {
  const { fetchStatus, fetchAddresses, status, isLoading } = useCopyBotStore();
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

      <div className="relative max-w-7xl mx-auto px-4 py-8">
        <DashboardHeader />

        <div className="mt-6">
          <CopyBotNavigation />
        </div>

        <div className="mt-4">
          <StatsCards />
        </div>

        <div className="mt-4">
          <ReconciliationCard />
        </div>

        <div className="mt-8">
          <RecentTradesTable />
        </div>
      </div>
    </div>
  );
}

