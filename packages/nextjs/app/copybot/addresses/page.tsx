"use client";

import { useEffect } from "react";
import { DashboardHeader, WatchedAddressesList } from "../_components";
import { GlobalTradingSettingsCard } from "../_components/GlobalTradingSettingsCard";
import { CopyBotNavigation } from "../_components/Navigation";
import { useCopyBotStore } from "../_store";

export default function AddressesPage() {
  const { fetchStatus } = useCopyBotStore();

  // Ensure status/settings are loaded for the global settings card + per-wallet explanations.
  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900">
      <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PGRlZnM+PHBhdHRlcm4gaWQ9ImdyaWQiIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCIgcGF0dGVyblVuaXRzPSJ1c2VyU3BhY2VPblVzZSI+PHBhdGggZD0iTSAxMCAwIEwgMCAwIDAgMTAiIGZpbGw9Im5vbmUiIHN0cm9rZT0icmdiYSgyNTUsMjU1LDI1NSwwLjAzKSIgc3Ryb2tlLXdpZHRoPSIxIi8+PC9wYXR0ZXJuPjwvZGVmcz48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSJ1cmwoI2dyaWQpIi8+PC9zdmc+')] opacity-50" />

      <div className="relative max-w-7xl mx-auto px-4 py-8">
        <DashboardHeader />

        <div className="mt-6">
          <CopyBotNavigation />
        </div>

        <div className="mt-6">
          <div className="mb-6">
            <h1 className="text-2xl md:text-3xl font-bold bg-gradient-to-r from-indigo-400 via-purple-400 to-pink-400 bg-clip-text text-transparent">
              Watched Wallets
            </h1>
            <p className="text-slate-400 mt-1">Manage who you follow, and how much you copy</p>
          </div>

          <div className="mb-6">
            <GlobalTradingSettingsCard />
          </div>

          <WatchedAddressesList />
        </div>
      </div>
    </div>
  );
}

