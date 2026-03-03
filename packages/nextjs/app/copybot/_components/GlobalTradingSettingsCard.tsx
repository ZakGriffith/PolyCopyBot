"use client";

import { useEffect, useState } from "react";
import { useCopyBotStore } from "../_store";
import { API_URL } from "../_utils/apiUrl";

type BuySizingMode = "TARGET_SPEND" | "MIRROR_WHALE_SIZE" | "MIRROR_WHALE_USD_PERCENT";
type SellSizingMode = "PROPORTIONAL" | "MIRROR_WHALE_SIZE" | "MIRROR_WHALE_USD_PERCENT";
type TradeExecutionMode = "LIMIT" | "MARKET_FOK" | "MARKET_FAK";

// Helper to normalize legacy "MARKET" to "MARKET_FOK"
const normalizeExecutionMode = (mode: string | undefined): TradeExecutionMode => {
  if (mode === "MARKET") return "MARKET_FOK"; // Legacy compatibility
  if (mode === "MARKET_FOK" || mode === "MARKET_FAK") return mode;
  return "LIMIT";
};

export function GlobalTradingSettingsCard() {
  const { status, updateSettings, fetchStatus, error, clearError } = useCopyBotStore();

  const s = status?.settings;
  const hasSettings = !!s;

  const [isSaving, setIsSaving] = useState(false);

  // Core global knobs (the ones that create the most confusion vs per-wallet)
  const [buyEnabled, setBuyEnabled] = useState<boolean>(s?.buyEnabled ?? true);
  const [dryRunMode, setDryRunMode] = useState<boolean>(s?.dryRunMode ?? true);
  const [tradeExecutionMode, setTradeExecutionMode] = useState<TradeExecutionMode>(
    normalizeExecutionMode(s?.tradeExecutionMode),
  );
  const [buySizingMode, setBuySizingMode] = useState<BuySizingMode>(
    (s?.buySizingMode as BuySizingMode) ?? "MIRROR_WHALE_SIZE",
  );
  const [sellSizingMode, setSellSizingMode] = useState<SellSizingMode>(
    (s?.sellSizingMode as SellSizingMode) ?? "MIRROR_WHALE_SIZE",
  );

  const [buyTargetSpendUsd, setBuyTargetSpendUsd] = useState<number>(s?.buyTargetSpendUsd ?? 2);
  const [mirrorWhaleUsdPercent, setMirrorWhaleUsdPercent] = useState<number>(s?.mirrorWhaleUsdPercent ?? 10);
  const [buyMaxAgeSeconds, setBuyMaxAgeSeconds] = useState<number>(s?.buyMaxAgeSeconds ?? 60);
  const [minSellShares, setMinSellShares] = useState<number>(s?.minSellShares ?? 0);

  // Global safety + defaults
  const [maxOpenPositions, setMaxOpenPositions] = useState<number>(s?.maxOpenPositions ?? 20);
  const [defaultPriceDeviationThreshold, setDefaultPriceDeviationThreshold] = useState<number>(
    s?.defaultPriceDeviationThreshold ?? 7,
  );
  const [maxMarketPercent, setMaxMarketPercent] = useState<number>(s?.maxMarketPercent ?? 25);

  // Advanced / less-frequently touched
  const [maxTradesPerMinute, setMaxTradesPerMinute] = useState<number>(s?.maxTradesPerMinute ?? 30);
  const [maxExposurePerMarket, setMaxExposurePerMarket] = useState<number>(s?.maxExposurePerMarket ?? 1000);

  const [takeProfitEnabled, setTakeProfitEnabled] = useState<boolean>(s?.takeProfitEnabled ?? false);
  const [takeProfitThresholdPct, setTakeProfitThresholdPct] = useState<number>(s?.takeProfitThresholdPct ?? 20);
  const [takeProfitMinSellPercent, setTakeProfitMinSellPercent] = useState<number>(s?.takeProfitMinSellPercent ?? 50);

  const [allowMarketSports, setAllowMarketSports] = useState<boolean>(s?.allowMarketSports ?? true);
  const [allowMarketCrypto, setAllowMarketCrypto] = useState<boolean>(s?.allowMarketCrypto ?? true);
  const [allowMarketPolitics, setAllowMarketPolitics] = useState<boolean>(s?.allowMarketPolitics ?? true);
  const [allowMarketOther, setAllowMarketOther] = useState<boolean>(s?.allowMarketOther ?? true);
  const [ignoreExposureCaps, setIgnoreExposureCaps] = useState<boolean>(s?.ignoreExposureCaps ?? false);
  const [minBalanceNewMarket, setMinBalanceNewMarket] = useState<number>(s?.minBalanceNewMarket ?? 100);
  const [adjustBelowMinimum, setAdjustBelowMinimum] = useState<boolean>(s?.adjustBelowMinimum ?? false);

  const [saveState, setSaveState] = useState<"idle" | "saving" | "success" | "error">("idle");
  const [saveMessage, setSaveMessage] = useState<string>("");
  const [exportDays, setExportDays] = useState<number>(30);
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    if (!s) return;
    setBuyEnabled(s.buyEnabled ?? true);
    setDryRunMode(s.dryRunMode ?? true);
    setTradeExecutionMode(normalizeExecutionMode(s.tradeExecutionMode));
    setBuySizingMode((s.buySizingMode as BuySizingMode) ?? "MIRROR_WHALE_SIZE");
    setSellSizingMode((s.sellSizingMode as SellSizingMode) ?? "MIRROR_WHALE_SIZE");
    setBuyTargetSpendUsd(s.buyTargetSpendUsd ?? 2);
    setMirrorWhaleUsdPercent(s.mirrorWhaleUsdPercent ?? 10);
    setBuyMaxAgeSeconds(s.buyMaxAgeSeconds ?? 60);
    setMinSellShares(s.minSellShares ?? 0);
    setMaxOpenPositions(s.maxOpenPositions ?? 20);
    setDefaultPriceDeviationThreshold(s.defaultPriceDeviationThreshold ?? 7);
    setMaxMarketPercent(s.maxMarketPercent ?? 25);
    setMaxTradesPerMinute(s.maxTradesPerMinute ?? 30);
    setMaxExposurePerMarket(s.maxExposurePerMarket ?? 1000);
    setTakeProfitEnabled(s.takeProfitEnabled ?? false);
    setTakeProfitThresholdPct(s.takeProfitThresholdPct ?? 20);
    setTakeProfitMinSellPercent(s.takeProfitMinSellPercent ?? 50);
    setAllowMarketSports(s.allowMarketSports ?? true);
    setAllowMarketCrypto(s.allowMarketCrypto ?? true);
    setAllowMarketPolitics(s.allowMarketPolitics ?? true);
    setAllowMarketOther(s.allowMarketOther ?? true);
    setIgnoreExposureCaps(s.ignoreExposureCaps ?? false);
    setMinBalanceNewMarket(s.minBalanceNewMarket ?? 100);
    setAdjustBelowMinimum(s.adjustBelowMinimum ?? false);
  }, [s]);

  const verifySavedSettings = (latest: typeof s, next: Record<string, unknown>) => {
    if (!latest) return false;
    return Object.entries(next).every(([key, value]) => {
      if (value === undefined) return true;
      const current = (latest as unknown as Record<string, unknown>)[key];
      if (typeof value === "number" && typeof current === "number") {
        return Number(current) === Number(value);
      }
      return current === value;
    });
  };

  const usesWhaleUsdPercent =
    buySizingMode === "MIRROR_WHALE_USD_PERCENT" || sellSizingMode === "MIRROR_WHALE_USD_PERCENT";
  const maxMarketPercentLimit = s?.dryRunMode ? 1000 : 100;
  const maxMarketPercentError =
    !Number.isFinite(maxMarketPercent) || maxMarketPercent < 0 || maxMarketPercent > maxMarketPercentLimit;
  const canSave = hasSettings && !isSaving && !maxMarketPercentError;

  const onSave = async () => {
    setIsSaving(true);
    setSaveState("saving");
    setSaveMessage("");
    clearError();
    try {
      const payload = {
        // Core
        buyEnabled,
        dryRunMode,
        tradeExecutionMode,
        buySizingMode,
        sellSizingMode,
        buyTargetSpendUsd,
        mirrorWhaleUsdPercent,
        buyMaxAgeSeconds,
        minSellShares,
        // Safety/defaults
        maxOpenPositions,
        defaultPriceDeviationThreshold,
        maxMarketPercent,
        // Advanced
        maxTradesPerMinute,
        maxExposurePerMarket,
        takeProfitEnabled,
        takeProfitThresholdPct,
        takeProfitMinSellPercent,
        allowMarketSports,
        allowMarketCrypto,
        allowMarketPolitics,
        allowMarketOther,
        ignoreExposureCaps,
        minBalanceNewMarket,
        adjustBelowMinimum,
      };

      const result = await updateSettings(payload);
      if (!result.success) {
        setSaveState("error");
        setSaveMessage(result.error || "Failed to save settings.");
        return;
      }

      await fetchStatus();
      const latestSettings = useCopyBotStore.getState().status?.settings;
      if (verifySavedSettings(latestSettings, payload)) {
        setSaveState("success");
      } else {
        setSaveState("error");
        setSaveMessage("Save did not persist. Please try again.");
      }
    } finally {
      setIsSaving(false);
    }
  };

  const onExportCSV = async () => {
    setIsExporting(true);
    try {
      const url = `${API_URL}/api/trades/export/csv?days=${exportDays}`;
      const res = await fetch(url);
      if (!res.ok) {
        throw new Error("Export failed");
      }
      const blob = await res.blob();
      const downloadUrl = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = downloadUrl;
      a.download = `polybot_trades_export_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(downloadUrl);
    } catch (err) {
      console.error("Export failed:", err);
      alert("Failed to export trades. Please try again.");
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div id="global-settings" className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold text-white">Global copy-trading settings</h2>
          <p className="text-sm text-slate-400 mt-1">
            These apply to <span className="text-slate-200 font-medium">all</span> watched wallets. Per-wallet overrides
            live in each wallet&apos;s <span className="text-slate-200 font-medium">Edit</span> panel.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={onSave}
            disabled={!canSave}
            className="px-4 py-2 rounded-lg bg-violet-600 text-white hover:bg-violet-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-semibold"
          >
            {isSaving ? "Saving…" : "Save changes"}
          </button>
        </div>
      </div>

      {!hasSettings && <div className="mt-4 text-slate-400 text-sm">Loading settings…</div>}

      {error && saveState !== "error" && (
        <div className="mt-4 flex items-start justify-between gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
          <div>{error}</div>
          <button onClick={clearError} className="text-red-200/80 hover:text-red-100 text-xs">
            Dismiss
          </button>
        </div>
      )}

      {saveState !== "idle" && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
          <div className="w-full max-w-sm rounded-xl border border-slate-700/60 bg-slate-900 p-5 text-slate-100 shadow-xl">
            {saveState === "saving" && (
              <div className="flex items-center gap-3">
                <div className="h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-transparent" />
                <div className="text-sm font-medium">Saving settings...</div>
              </div>
            )}

            {saveState === "success" && (
              <div className="space-y-4">
                <div className="text-sm font-semibold text-emerald-300">Data saved</div>
                <div className="text-sm text-slate-300">Your settings were saved and verified.</div>
                <div className="flex justify-end">
                  <button
                    onClick={() => setSaveState("idle")}
                    className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-400"
                  >
                    OK
                  </button>
                </div>
              </div>
            )}

            {saveState === "error" && (
              <div className="space-y-4">
                <div className="text-sm font-semibold text-red-300">Save failed</div>
                <div className="text-sm text-slate-300">
                  {saveMessage || "We could not confirm the save. Please try again."}
                </div>
                <div className="flex justify-end">
                  <button
                    onClick={() => setSaveState("idle")}
                    className="rounded-lg bg-slate-700 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-600"
                  >
                    OK
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {hasSettings && (
        <div className="mt-5 grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Core behavior */}
          <div className="bg-slate-800/40 border border-slate-700/40 rounded-xl p-4">
            <div className="text-sm font-semibold text-white mb-3">Core behavior</div>

            <div className="flex items-center justify-between">
              <div>
                <div className="text-slate-200 text-sm font-medium">BUY enabled</div>
                <div className="text-xs text-slate-500">When off, we still allow SELL/REDEEM.</div>
              </div>
              <button
                onClick={() => setBuyEnabled(v => !v)}
                className={`w-12 h-6 rounded-full transition-colors ${buyEnabled ? "bg-emerald-500" : "bg-slate-600"}`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-white transform transition-transform ${
                    buyEnabled ? "translate-x-6" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>

            <div className="mt-4 flex items-center justify-between">
              <div>
                <div className="text-slate-200 text-sm font-medium">Dry Run Mode</div>
                <div className="text-xs text-slate-500">When off, trades are live.</div>
              </div>
              <button
                onClick={() => setDryRunMode(v => !v)}
                className={`w-12 h-6 rounded-full transition-colors ${dryRunMode ? "bg-amber-500" : "bg-slate-600"}`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-white transform transition-transform ${
                    dryRunMode ? "translate-x-6" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>

            <div className="mt-4">
              <div className="text-slate-200 text-sm font-medium mb-2">Order Type</div>
              <div className="flex rounded-lg overflow-hidden border border-slate-600">
                <button
                  onClick={() => setTradeExecutionMode("LIMIT")}
                  className={`flex-1 px-2 py-2 text-xs font-semibold transition-colors ${
                    tradeExecutionMode === "LIMIT"
                      ? "bg-violet-600 text-white"
                      : "bg-slate-800 text-slate-400 hover:bg-slate-700"
                  }`}
                >
                  FAK Limit
                </button>
                <button
                  onClick={() => setTradeExecutionMode("MARKET_FOK")}
                  className={`flex-1 px-2 py-2 text-xs font-semibold transition-colors ${
                    tradeExecutionMode === "MARKET_FOK"
                      ? "bg-orange-500 text-white"
                      : "bg-slate-800 text-slate-400 hover:bg-slate-700"
                  }`}
                >
                  Market FOK
                </button>
                <button
                  onClick={() => setTradeExecutionMode("MARKET_FAK")}
                  className={`flex-1 px-2 py-2 text-xs font-semibold transition-colors ${
                    tradeExecutionMode === "MARKET_FAK"
                      ? "bg-amber-500 text-white"
                      : "bg-slate-800 text-slate-400 hover:bg-slate-700"
                  }`}
                >
                  Market FAK
                </button>
              </div>
              <div className="mt-2 p-2 bg-slate-800/50 rounded-lg border border-slate-700/50">
                {tradeExecutionMode === "LIMIT" && (
                  <div className="text-xs">
                    <span className="text-violet-400 font-semibold">FAK at Bid/Ask (Recommended)</span>
                    <p className="text-slate-400 mt-1">
                      Places a Fill-and-Kill order at the current bid (sells) or ask (buys). Fills immediately at that
                      price or better, cancels any unfilled remainder. No retry. Best for copy trading — fast execution
                      with price control.
                    </p>
                  </div>
                )}
                {tradeExecutionMode === "MARKET_FOK" && (
                  <div className="text-xs">
                    <span className="text-orange-400 font-semibold">Market FOK (Fill or Kill)</span>
                    <p className="text-slate-400 mt-1">
                      Sweeps the orderbook with no price limit. Must fill 100% or the entire order is cancelled. Risk of
                      slippage on large orders. Good when you need the full position or nothing.
                    </p>
                  </div>
                )}
                {tradeExecutionMode === "MARKET_FAK" && (
                  <div className="text-xs">
                    <span className="text-amber-400 font-semibold">Market FAK (Fill and Kill)</span>
                    <p className="text-slate-400 mt-1">
                      Sweeps the orderbook with no price limit. Fills what&apos;s available, cancels the rest. Risk of
                      slippage on large orders. May result in smaller positions than requested.
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="mt-3">
              <label className="text-xs text-slate-400 block mb-1">BUY sizing mode (global)</label>
              <select
                value={buySizingMode}
                onChange={e => setBuySizingMode(e.target.value as BuySizingMode)}
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-violet-500 text-sm"
              >
                <option value="TARGET_SPEND">Target spend ($)</option>
                <option value="MIRROR_WHALE_USD_PERCENT">Mirror whale USD (%)</option>
                <option value="MIRROR_WHALE_SIZE">Mirror whale shares (uses per-wallet multiplier)</option>
              </select>
            </div>

            <div className="mt-3">
              <label className="text-xs text-slate-400 block mb-1">SELL sizing mode (global)</label>
              <select
                value={sellSizingMode}
                onChange={e => setSellSizingMode(e.target.value as SellSizingMode)}
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-violet-500 text-sm"
              >
                <option value="PROPORTIONAL">Proportional (sell % of our position)</option>
                <option value="MIRROR_WHALE_USD_PERCENT">Mirror whale USD (%)</option>
                <option value="MIRROR_WHALE_SIZE">Mirror whale shares (uses per-wallet multiplier)</option>
              </select>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-slate-400 block mb-1">BUY target spend ($)</label>
                <input
                  type="number"
                  value={buyTargetSpendUsd}
                  onChange={e => setBuyTargetSpendUsd(Number(e.target.value))}
                  min={0}
                  step={0.5}
                  disabled={buySizingMode !== "TARGET_SPEND"}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white disabled:opacity-60 text-sm"
                />
                <div className="mt-1 text-[11px] text-slate-500 leading-snug">
                  <span className="text-slate-300 font-medium">What it is:</span> the approximate $ amount we try to
                  spend per BUY.
                  <br />
                  <span className="text-slate-300 font-medium">When it applies:</span> only when BUY sizing mode is{" "}
                  <span className="text-slate-300">Target spend ($)</span>.
                </div>
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1">Mirror whale USD % (global)</label>
                <input
                  type="number"
                  value={mirrorWhaleUsdPercent}
                  onChange={e => setMirrorWhaleUsdPercent(Number(e.target.value))}
                  min={0}
                  max={200}
                  step={0.5}
                  disabled={!usesWhaleUsdPercent}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white disabled:opacity-60 text-sm"
                />
                <div className="mt-1 text-[11px] text-slate-500 leading-snug">
                  Used when a wallet&apos;s <span className="text-slate-300">Mirror whale USD % override</span> is
                  blank.
                </div>
              </div>
            </div>

            <div className="mt-4 flex items-center justify-between">
              <div>
                <div className="text-slate-200 text-sm font-medium">Adjust small BUYs up</div>
                <div className="text-xs text-slate-500">
                  When a BUY is below Polymarket&apos;s ~$1 minimum, bump it to $1.15 instead of skipping.
                </div>
              </div>
              <button
                onClick={() => setAdjustBelowMinimum(v => !v)}
                className={`w-12 h-6 rounded-full transition-colors shrink-0 ${adjustBelowMinimum ? "bg-emerald-500" : "bg-slate-600"}`}
              >
                <div
                  className={`w-5 h-5 rounded-full bg-white transform transition-transform ${
                    adjustBelowMinimum ? "translate-x-6" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-slate-400 block mb-1">BUY max age (sec)</label>
                <input
                  type="number"
                  value={buyMaxAgeSeconds}
                  onChange={e => setBuyMaxAgeSeconds(Number(e.target.value))}
                  min={5}
                  max={600}
                  step={5}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1">Min sell shares</label>
                <input
                  type="number"
                  value={minSellShares}
                  onChange={e => setMinSellShares(Number(e.target.value))}
                  min={0}
                  step={1}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white text-sm"
                />
              </div>
            </div>
          </div>

          {/* Safety + defaults */}
          <div className="bg-slate-800/40 border border-slate-700/40 rounded-xl p-4">
            <div className="text-sm font-semibold text-white mb-3">Safety & defaults</div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-slate-400 block mb-1">Max open positions</label>
                <input
                  type="number"
                  value={maxOpenPositions}
                  onChange={e => setMaxOpenPositions(Number(e.target.value))}
                  min={1}
                  max={1000}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1">Default price threshold (%)</label>
                <input
                  type="number"
                  value={defaultPriceDeviationThreshold}
                  onChange={e => setDefaultPriceDeviationThreshold(Number(e.target.value))}
                  min={0}
                  max={50}
                  step={0.5}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white text-sm"
                />
                <div className="mt-1 text-[11px] text-slate-500 leading-snug">
                  Warning: updating this overwrites each wallet&apos;s per-wallet threshold.
                </div>
              </div>
            </div>

            <div className="mt-3">
              <div className="text-xs text-slate-400 font-medium mb-2">Per‑market exposure caps</div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-slate-400 block mb-1">Max per market (% of balance)</label>
                  <input
                    type="number"
                    value={maxMarketPercent}
                    onChange={e => setMaxMarketPercent(Number(e.target.value))}
                    min={0}
                    max={maxMarketPercentLimit}
                    step={0.5}
                    className={`w-full px-3 py-2 bg-slate-900 border rounded-lg text-white text-sm ${
                      maxMarketPercentError ? "border-red-500" : "border-slate-700"
                    }`}
                  />
                  {maxMarketPercentError && (
                    <div className="mt-1 text-[11px] text-red-400">
                      Enter a % between 0 and {maxMarketPercentLimit}.
                    </div>
                  )}
                  <div className="mt-1 text-[11px] text-slate-500 leading-snug">
                    % cap in USD: ~$
                    {Number(((s?.accountBalance ?? 0) * (maxMarketPercent / 100)).toFixed(2)).toFixed(2)} (balance $
                    {Number((s?.accountBalance ?? 0).toFixed(2)).toFixed(2)}).
                  </div>
                </div>
                <div>
                  <label className="text-xs text-slate-400 block mb-1">Max per market ($ cap)</label>
                  <input
                    type="number"
                    value={maxExposurePerMarket}
                    onChange={e => setMaxExposurePerMarket(Number(e.target.value))}
                    min={0}
                    step={10}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white text-sm"
                  />
                  <div className="mt-1 text-[11px] text-slate-500 leading-snug">
                    Absolute USD backstop for any single market.
                  </div>
                </div>
              </div>
              <div className="mt-2 text-[11px] text-slate-500 leading-snug">
                <span className="text-slate-300 font-medium">How it works:</span> the bot uses the smaller of these two
                caps. If exceeded, trades are skipped with <span className="text-slate-300">MAX_EXPOSURE_REACHED</span>.
                Setting the % cap to <span className="text-slate-300">0</span> effectively blocks all BUYs in any market
                (USD cap will not apply).
              </div>

              <div className="mt-3 flex items-center justify-between">
                <div>
                  <div className="text-slate-200 text-sm font-medium">Bypass exposure caps</div>
                  <div className="text-xs text-slate-500">Ignore per-market caps (balance check still applies)</div>
                </div>
                <button
                  onClick={() => setIgnoreExposureCaps(v => !v)}
                  className={`w-12 h-6 rounded-full transition-colors ${ignoreExposureCaps ? "bg-orange-500" : "bg-slate-600"}`}
                >
                  <div
                    className={`w-5 h-5 rounded-full bg-white transform transition-transform ${
                      ignoreExposureCaps ? "translate-x-6" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
              {ignoreExposureCaps && (
                <div className="mt-2 text-[11px] text-orange-300 bg-orange-500/10 border border-orange-500/30 rounded-lg px-2 py-1.5">
                  ⚠️ Exposure caps disabled - you can invest unlimited amounts per market (as long as you have the
                  funds).
                </div>
              )}
            </div>

            <div className="mt-3">
              <label className="text-xs text-slate-400 block mb-1">Min balance to enter new market ($)</label>
              <input
                type="number"
                value={minBalanceNewMarket}
                onChange={e => setMinBalanceNewMarket(Number(e.target.value))}
                min={0}
                step={10}
                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white text-sm"
              />
              <div className="mt-1 text-[11px] text-slate-500 leading-snug">
                Skip BUY trades for <span className="text-slate-300">new markets</span> (no existing position) when
                wallet balance is below this threshold. Set to <span className="text-slate-300">0</span> to disable.
                Existing positions can still be added to regardless of balance.
              </div>
            </div>

            <div className="mt-4 border-t border-slate-700/50 pt-3">
              <div className="text-xs text-slate-400 font-medium mb-2">Per-wallet settings live below</div>
              <ul className="text-[12px] text-slate-500 space-y-1">
                <li>
                  - Per-wallet <span className="text-slate-300">Trade size multiplier (%)</span> affects Mirror whale
                  shares mode.
                </li>
                <li>
                  - Per-wallet <span className="text-slate-300">Mirror whale USD % override</span> only affects Mirror
                  whale USD % mode.
                </li>
                <li>
                  - Per-wallet <span className="text-slate-300">Max unfavorable price move (%)</span> is a BUY-only skip
                  guardrail.
                </li>
              </ul>
            </div>
          </div>

          {/* Advanced */}
          <div className="bg-slate-800/40 border border-slate-700/40 rounded-xl p-4">
            <div className="text-sm font-semibold text-white mb-3">Advanced (optional)</div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-slate-400 block mb-1">Max trades / min</label>
                <input
                  type="number"
                  value={maxTradesPerMinute}
                  onChange={e => setMaxTradesPerMinute(Number(e.target.value))}
                  min={1}
                  max={100}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white text-sm"
                />
              </div>
              <div>
                <label className="text-xs text-slate-400 block mb-1">Max exposure / market ($)</label>
                <input
                  type="number"
                  value={maxExposurePerMarket}
                  onChange={e => setMaxExposurePerMarket(Number(e.target.value))}
                  min={0}
                  step={10}
                  className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white text-sm"
                />
              </div>
            </div>

            <div className="mt-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-slate-200 text-sm font-medium">Take profit</div>
                  <div className="text-xs text-slate-500">Optional: force larger sells when in profit</div>
                </div>
                <button
                  onClick={() => setTakeProfitEnabled(v => !v)}
                  className={`w-12 h-6 rounded-full transition-colors ${takeProfitEnabled ? "bg-emerald-500" : "bg-slate-600"}`}
                >
                  <div
                    className={`w-5 h-5 rounded-full bg-white transform transition-transform ${
                      takeProfitEnabled ? "translate-x-6" : "translate-x-0.5"
                    }`}
                  />
                </button>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-slate-400 block mb-1">Profit threshold (%)</label>
                  <input
                    type="number"
                    value={takeProfitThresholdPct}
                    onChange={e => setTakeProfitThresholdPct(Number(e.target.value))}
                    min={0}
                    step={1}
                    disabled={!takeProfitEnabled}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white disabled:opacity-60 text-sm"
                  />
                </div>
                <div>
                  <label className="text-xs text-slate-400 block mb-1">Min sell (%)</label>
                  <input
                    type="number"
                    value={takeProfitMinSellPercent}
                    onChange={e => setTakeProfitMinSellPercent(Number(e.target.value))}
                    min={0}
                    max={100}
                    step={5}
                    disabled={!takeProfitEnabled}
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-white disabled:opacity-60 text-sm"
                  />
                </div>
              </div>
            </div>

            <div className="mt-4 border-t border-slate-700/50 pt-3">
              <div className="text-xs text-slate-400 font-medium mb-2">Market allowlist</div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                {[
                  ["Sports", allowMarketSports, setAllowMarketSports],
                  ["Crypto", allowMarketCrypto, setAllowMarketCrypto],
                  ["Politics", allowMarketPolitics, setAllowMarketPolitics],
                  ["Other", allowMarketOther, setAllowMarketOther],
                ].map(([label, value, setter]) => (
                  <button
                    key={String(label)}
                    onClick={() => (setter as any)((v: boolean) => !v)}
                    className={`px-3 py-2 rounded-lg border transition-colors ${
                      (value as boolean)
                        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                        : "border-slate-700/60 bg-slate-900/40 text-slate-300"
                    }`}
                  >
                    {String(label)}: {(value as boolean) ? "ON" : "OFF"}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Export Section */}
      {hasSettings && (
        <div className="mt-5 bg-slate-800/40 border border-slate-700/40 rounded-xl p-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <div className="text-sm font-semibold text-white mb-1">Export Trade Data</div>
              <p className="text-xs text-slate-400 leading-relaxed max-w-xl">
                Download a comprehensive CSV containing all observed trades and what the bot did with each one. Includes
                dry run vs. live mode, price differences, slippage, fill rates, skip reasons, and more.
              </p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <div className="flex items-center gap-2">
                <label className="text-xs text-slate-400">Days:</label>
                <select
                  value={exportDays}
                  onChange={e => setExportDays(Number(e.target.value))}
                  className="px-2 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-white text-sm focus:outline-none focus:ring-2 focus:ring-violet-500"
                >
                  <option value={1}>1</option>
                  <option value={7}>7</option>
                  <option value={14}>14</option>
                  <option value={30}>30</option>
                  <option value={60}>60</option>
                  <option value={90}>90</option>
                  <option value={180}>180</option>
                  <option value={365}>365</option>
                </select>
              </div>
              <button
                onClick={onExportCSV}
                disabled={isExporting}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-semibold flex items-center gap-2"
              >
                {isExporting ? (
                  <>
                    <div className="h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
                    Exporting…
                  </>
                ) : (
                  <>
                    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"
                      />
                    </svg>
                    Export CSV
                  </>
                )}
              </button>
            </div>
          </div>
          <div className="mt-3 text-[11px] text-slate-500 leading-snug">
            <span className="text-slate-300 font-medium">CSV includes:</span> Mode (DRY_RUN/LIVE), observed trade
            details (time, market, side, price, size), bot action (EXECUTED/SKIPPED/NO_ACTION), skip reasons, executed
            trade details (requested vs. executed price/size), price differences, fill rate %, slippage, latency,
            realized P/L, and more.
          </div>
        </div>
      )}
    </div>
  );
}
