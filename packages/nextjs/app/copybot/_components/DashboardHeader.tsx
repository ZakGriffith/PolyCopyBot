"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useCopyBotStore } from "../_store";
import { API_URL } from "../_utils/apiUrl";

interface ArchiveFailure {
  tradeCount: number;
  error: string;
  message: string;
}

export function DashboardHeader() {
  const router = useRouter();
  const { status, toggleKillSwitch, resetDryRun, fetchStatus } = useCopyBotStore();
  const [isResetting, setIsResetting] = useState(false);
  const [isLiquidating, setIsLiquidating] = useState(false);
  const [showLiquidateConfirm, setShowLiquidateConfirm] = useState(false);
  const [isLiquidatingWallet, setIsLiquidatingWallet] = useState(false);
  const [showLiquidateWalletConfirm, setShowLiquidateWalletConfirm] = useState(false);
  const [showArchiveFailureModal, setShowArchiveFailureModal] = useState(false);
  const [archiveFailure, setArchiveFailure] = useState<ArchiveFailure | null>(null);

  const killSwitchActive = status?.settings.killSwitchActive ?? false;
  const dryRunMode = status?.settings.dryRunMode ?? true;
  const openPositions = status?.globalPnl?.openPositionsCount ?? 0;

  const handleLiquidateAll = async () => {
    setIsLiquidating(true);
    setShowLiquidateConfirm(false);
    try {
      const res = await fetch(`${API_URL}/api/positions/liquidate-all`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ redeemOnChain: true }),
      });
      const data = await res.json();
      if (data.success) {
        const redeemLine =
          data.redeemResult && typeof data.redeemResult.totalRedeemed === "number"
            ? `\nRedeemed on-chain: ${data.redeemResult.totalRedeemed} (est. $${Number(
                data.redeemResult.totalUsdcRedeemed || 0,
              ).toFixed(2)})`
            : "";
        const errorLines =
          Array.isArray(data.errors) && data.errors.length > 0
            ? `\n\nErrors:\n- ${data.errors.slice(0, 10).join("\n- ")}${
                data.errors.length > 10 ? `\n...and ${data.errors.length - 10} more` : ""
              }`
            : "";
        alert(`✅ Liquidation queued!\n\n${data.message}${redeemLine}${errorLines}`);
        fetchStatus(); // Refresh status
      } else {
        alert(`❌ Liquidation failed: ${data.error}`);
      }
    } catch (error) {
      alert(`❌ Error: ${error instanceof Error ? error.message : "Unknown error"}`);
    } finally {
      setIsLiquidating(false);
    }
  };

  const handleLiquidateWalletHoldings = async () => {
    setIsLiquidatingWallet(true);
    setShowLiquidateWalletConfirm(false);
    try {
      const res = await fetch(`${API_URL}/api/positions/liquidate-wallet-holdings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ priceBufferPercent: 2, redeemOnChain: true }),
      });
      const data = await res.json();

      if (data.success) {
        const redeemLine =
          data.redeemResult && typeof data.redeemResult.totalRedeemed === "number"
            ? `\nRedeemed on-chain: ${data.redeemResult.totalRedeemed} (est. $${Number(
                data.redeemResult.totalUsdcRedeemed || 0,
              ).toFixed(2)})`
            : "";
        const redeemHint =
          (data.redeemableCount || 0) > 0
            ? `\n\nRedeemable winners detected: ${data.redeemableCount} (est. $${Number(data.totalRedeemableValue || 0).toFixed(2)}).`
            : "";
        const errorLines =
          Array.isArray(data.errors) && data.errors.length > 0
            ? `\n\nErrors:\n- ${data.errors.slice(0, 10).join("\n- ")}${
                data.errors.length > 10 ? `\n...and ${data.errors.length - 10} more` : ""
              }`
            : "";
        alert(
          `✅ Wallet liquidation queued!\n\n${data.message}\nQueued: ${data.queued ?? 0}\nSellable: ${data.sellableCount ?? 0}\nRedeemable: ${data.redeemableCount ?? 0}${redeemLine}${redeemHint}${errorLines}`,
        );
        fetchStatus();
      } else {
        alert(`❌ Wallet liquidation failed: ${data.error}`);
      }
    } catch (error) {
      alert(`❌ Error: ${error instanceof Error ? error.message : "Unknown error"}`);
    } finally {
      setIsLiquidatingWallet(false);
    }
  };

  return (
    <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
      <div>
        <h1 className="text-3xl font-bold bg-gradient-to-r from-indigo-400 via-purple-400 to-pink-400 bg-clip-text text-transparent">
          Polymarket Copy Bot
        </h1>
        <p className="text-slate-400 mt-1">Automated copy trading for prediction markets</p>
      </div>

      <div className="flex items-center gap-4">
        {/* Dry Run Indicator */}
        {dryRunMode && (
          <div className="px-3 py-1.5 rounded-full bg-amber-500/20 border border-amber-500/30 text-amber-400 text-sm font-medium flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
            Dry Run Mode
          </div>
        )}

        {/* Kill Switch */}
        <button
          onClick={() => toggleKillSwitch(!killSwitchActive)}
          className={`px-4 py-2 rounded-lg font-semibold transition-all duration-200 flex items-center gap-2 ${
            killSwitchActive
              ? "bg-red-500/20 border border-red-500/40 text-red-400 hover:bg-red-500/30"
              : "bg-emerald-500/20 border border-emerald-500/40 text-emerald-400 hover:bg-emerald-500/30"
          }`}
        >
          <span
            className={`w-3 h-3 rounded-full ${killSwitchActive ? "bg-red-500" : "bg-emerald-500 animate-pulse"}`}
          />
          {killSwitchActive ? "HALTED" : "ACTIVE"}
        </button>

        {/* Liquidate All Button */}
        <button
          onClick={() => setShowLiquidateConfirm(true)}
          disabled={isLiquidating || openPositions === 0}
          className="px-4 py-2 rounded-lg font-semibold transition-all duration-200 flex items-center gap-2 bg-orange-500/20 border border-orange-500/40 text-orange-400 hover:bg-orange-500/30 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isLiquidating ? (
            <>
              <div className="w-4 h-4 border-2 border-orange-400 border-t-transparent rounded-full animate-spin" />
              Liquidating...
            </>
          ) : (
            <>
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                />
              </svg>
              Liquidate All ({openPositions})
            </>
          )}
        </button>

        {/* Liquidate Wallet (Real Holdings) */}
        <button
          onClick={() => setShowLiquidateWalletConfirm(true)}
          disabled={isLiquidatingWallet || dryRunMode}
          title={
            dryRunMode
              ? "Only available in live mode (uses real Polymarket wallet holdings)"
              : "Liquidate based on real Polymarket holdings"
          }
          className="px-4 py-2 rounded-lg font-semibold transition-all duration-200 flex items-center gap-2 bg-red-500/15 border border-red-500/40 text-red-300 hover:bg-red-500/25 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isLiquidatingWallet ? (
            <>
              <div className="w-4 h-4 border-2 border-red-300 border-t-transparent rounded-full animate-spin" />
              Liquidating wallet...
            </>
          ) : (
            <>Liquidate Wallet (real)</>
          )}
        </button>

        {/* Reset Button - Only enabled in dry run mode */}
        <button
          onClick={async () => {
            if (!dryRunMode) {
              alert("Reset is disabled in live mode to protect your real positions.");
              return;
            }
            if (
              confirm(
                "Reset dry run? This will archive all trades and then clear positions/history. Watched addresses will be kept.",
              )
            ) {
              setIsResetting(true);
              const result = await resetDryRun();
              setIsResetting(false);

              if (!result.success && "archiveFailed" in result && result.archiveFailed) {
                // Show modal asking user what to do
                setArchiveFailure({
                  tradeCount: "tradeCount" in result ? result.tradeCount : 0,
                  error: "error" in result ? result.error || "Unknown error" : "Unknown error",
                  message: "message" in result ? result.message || "Archive failed" : "Archive failed",
                });
                setShowArchiveFailureModal(true);
              } else if (result.success) {
                // Success - optionally show a brief confirmation
                console.log(`Reset complete. Archived ${result.archivedCount} trades to session ${result.sessionId}`);
              }
            }
          }}
          disabled={isResetting || !dryRunMode}
          title={!dryRunMode ? "Reset is disabled in live mode" : "Reset all dry run data"}
          className={`px-4 py-2 rounded-lg font-medium transition-all duration-200 flex items-center gap-2 ${
            !dryRunMode
              ? "bg-slate-800/30 border border-slate-700/30 text-slate-600 cursor-not-allowed"
              : "bg-slate-700/50 border border-slate-600/50 text-slate-300 hover:bg-slate-600/50 hover:text-white disabled:opacity-50 disabled:cursor-not-allowed"
          }`}
        >
          {isResetting ? (
            <>
              <div className="w-4 h-4 border-2 border-slate-400 border-t-transparent rounded-full animate-spin" />
              Resetting...
            </>
          ) : (
            <>
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
              Reset
            </>
          )}
        </button>

        {/* Settings */}
        <button
          onClick={() => router.push("/copybot/addresses#global-settings")}
          title="Global copy-trading settings are managed in Watched Addresses"
          className="p-2 rounded-lg bg-slate-800/50 border border-slate-700/50 text-slate-400 hover:text-white hover:border-slate-600 transition-colors"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
            />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </button>
      </div>

      {/* Liquidate Confirmation Modal */}
      {showLiquidateConfirm && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-red-700/50 rounded-xl p-6 w-full max-w-md">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-12 h-12 rounded-full bg-red-500/20 flex items-center justify-center">
                <svg className="w-6 h-6 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                  />
                </svg>
              </div>
              <div>
                <h3 className="text-xl font-bold text-white">Liquidate All Positions?</h3>
                <p className="text-slate-400 text-sm">This action cannot be undone</p>
              </div>
            </div>

            <div className="bg-slate-800/50 rounded-lg p-4 mb-4">
              <div className="flex justify-between text-sm mb-2">
                <span className="text-slate-400">Open Positions:</span>
                <span className="text-white font-mono">{openPositions}</span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-slate-400">Total Invested:</span>
                <span className="text-white font-mono">
                  ${parseFloat(status?.globalPnl?.openPositionsCost || "0").toFixed(2)}
                </span>
              </div>
            </div>

            <p className="text-slate-300 text-sm mb-6">
              This will create <strong className="text-orange-400">SELL orders</strong> for all {openPositions} open
              positions. Orders will be executed at current market prices.
            </p>

            <div className="flex gap-3">
              <button
                onClick={() => setShowLiquidateConfirm(false)}
                className="flex-1 px-4 py-2.5 bg-slate-700 hover:bg-slate-600 rounded-lg text-white font-medium transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleLiquidateAll}
                className="flex-1 px-4 py-2.5 bg-red-600 hover:bg-red-500 rounded-lg text-white font-semibold transition-colors"
              >
                🔥 Liquidate All
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Liquidate Wallet Holdings Confirmation Modal */}
      {showLiquidateWalletConfirm && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-red-700/50 rounded-xl p-6 w-full max-w-md">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-12 h-12 rounded-full bg-red-500/20 flex items-center justify-center">
                <svg className="w-6 h-6 text-red-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                  />
                </svg>
              </div>
              <div>
                <h3 className="text-xl font-bold text-white">Liquidate Wallet (real holdings)?</h3>
                <p className="text-slate-400 text-sm">Sells what Polymarket says you currently hold</p>
              </div>
            </div>

            <p className="text-slate-300 text-sm mb-6">
              This bypasses DB drift/phantom positions by pulling your wallet positions from Polymarket&apos;s Data API,
              then queuing emergency <strong className="text-red-300">SELL</strong> orders with a small price buffer to
              help fills.
            </p>

            <div className="flex gap-3">
              <button
                onClick={() => setShowLiquidateWalletConfirm(false)}
                className="flex-1 px-4 py-2.5 bg-slate-700 hover:bg-slate-600 rounded-lg text-white font-medium transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleLiquidateWalletHoldings}
                className="flex-1 px-4 py-2.5 bg-red-600 hover:bg-red-500 rounded-lg text-white font-semibold transition-colors"
              >
                🔥 Liquidate wallet
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Archive Failure Modal */}
      {showArchiveFailureModal && archiveFailure && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-amber-600/50 rounded-xl p-6 w-full max-w-lg">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-12 h-12 rounded-full bg-amber-500/20 flex items-center justify-center">
                <svg className="w-6 h-6 text-amber-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                  />
                </svg>
              </div>
              <div>
                <h3 className="text-xl font-bold text-white">Archive Failed</h3>
                <p className="text-slate-400 text-sm">Could not backup trade data before reset</p>
              </div>
            </div>

            <div className="bg-red-900/20 border border-red-700/30 rounded-lg p-4 mb-4">
              <p className="text-red-300 text-sm font-mono break-all">{archiveFailure.error}</p>
            </div>

            <div className="bg-slate-800/50 rounded-lg p-4 mb-4">
              <div className="flex justify-between text-sm">
                <span className="text-slate-400">Trades at risk:</span>
                <span className="text-amber-400 font-bold font-mono">{archiveFailure.tradeCount}</span>
              </div>
            </div>

            <p className="text-slate-300 text-sm mb-6">{archiveFailure.message}</p>

            <div className="flex flex-col gap-3">
              <button
                onClick={() => {
                  setShowArchiveFailureModal(false);
                  setArchiveFailure(null);
                }}
                className="w-full px-4 py-3 bg-emerald-600 hover:bg-emerald-500 rounded-lg text-white font-semibold transition-colors"
              >
                ✓ Cancel Reset (Keep Data Safe)
              </button>
              <button
                onClick={async () => {
                  setShowArchiveFailureModal(false);
                  setArchiveFailure(null);
                  setIsResetting(true);
                  await resetDryRun(true); // Force reset
                  setIsResetting(false);
                }}
                className="w-full px-4 py-2.5 bg-red-600/80 hover:bg-red-600 rounded-lg text-white font-medium transition-colors"
              >
                ⚠️ Force Reset Anyway (Data Will Be Lost)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Settings modal removed: global settings are now edited on /copybot/addresses.
