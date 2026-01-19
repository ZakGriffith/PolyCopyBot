"use client";

import { useState, useEffect } from "react";
import { useCopyBotStore, WatchedAddress } from "../_store";

export function WatchedAddressesList() {
  const {
    addresses,
    addAddress,
    updateAddress,
    removeAddress,
    isLoading,
    error,
    clearError,
    setSelectedAddressId,
    selectedAddressId,
    fetchAddresses,
  } = useCopyBotStore();

  // Fetch addresses when component mounts
  useEffect(() => {
    fetchAddresses();
  }, [fetchAddresses]);

  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const activeAddresses = addresses.filter((a) => !a.removedAt);
  const removedAddresses = addresses.filter((a) => a.removedAt);

  return (
    <div className="bg-gradient-to-b from-slate-800 to-slate-900 border border-slate-600/50 rounded-xl overflow-hidden shadow-xl">
      <div className="p-4 border-b border-slate-600/50 flex items-center justify-between bg-slate-800/80">
        <h2 className="text-lg font-semibold text-slate-100">Watched Addresses</h2>
        <button
          onClick={() => setShowAddForm(true)}
          className="p-2 rounded-lg bg-violet-600 text-white hover:bg-violet-500 transition-colors shadow-lg shadow-violet-500/20"
        >
          <svg
            className="w-4 h-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M12 4v16m8-8H4"
            />
          </svg>
        </button>
      </div>

      {error && (
        <div className="p-3 bg-red-500/20 border-b border-red-500/30 flex items-center justify-between">
          <span className="text-red-400 text-sm">{error}</span>
          <button onClick={clearError} className="text-red-400 hover:text-red-300">
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {showAddForm && (
        <AddAddressForm
          onClose={() => setShowAddForm(false)}
          onAdd={addAddress}
        />
      )}

      <div className="divide-y divide-slate-700/30 max-h-[400px] overflow-y-auto">
        {activeAddresses.length === 0 && !isLoading ? (
          <div className="p-8 text-center text-slate-400">
            No addresses being watched.
            <br />
            <span className="text-violet-400">Add one to start copy trading!</span>
          </div>
        ) : (
          activeAddresses.map((address) => (
            <AddressRow
              key={address.id}
              address={address}
              isSelected={selectedAddressId === address.id}
              isEditing={editingId === address.id}
              onSelect={() =>
                setSelectedAddressId(
                  selectedAddressId === address.id ? null : address.id
                )
              }
              onEdit={() => setEditingId(address.id)}
              onCancelEdit={() => setEditingId(null)}
              onUpdate={updateAddress}
              onRemove={removeAddress}
            />
          ))
        )}
      </div>

      {removedAddresses.length > 0 && (
        <div className="border-t border-slate-600/50 bg-slate-900/50">
          <details className="group">
            <summary className="p-3 text-sm text-slate-400 cursor-pointer hover:text-slate-300 flex items-center gap-2 transition-colors">
              <svg
                className="w-4 h-4 transition-transform group-open:rotate-90 text-slate-500"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5l7 7-7 7"
                />
              </svg>
              Removed Addresses ({removedAddresses.length})
            </summary>
            <div className="divide-y divide-slate-700/20 bg-slate-900/30">
              {removedAddresses.map((address) => (
                <div
                  key={address.id}
                  className="p-3 opacity-60 cursor-pointer hover:opacity-80 hover:bg-slate-800/30 transition-all"
                  onClick={() => setSelectedAddressId(address.id)}
                >
                  <div className="text-sm text-slate-300 font-mono truncate">
                    {address.label || truncateAddress(address.address)}
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    P/L: {formatPnl(parseFloat(address.stats?.totalPnl || "0"))}
                  </div>
                </div>
              ))}
            </div>
          </details>
        </div>
      )}
    </div>
  );
}

function AddressRow({
  address,
  isSelected,
  isEditing,
  onSelect,
  onEdit,
  onCancelEdit,
  onUpdate,
  onRemove,
}: {
  address: WatchedAddress;
  isSelected: boolean;
  isEditing: boolean;
  onSelect: () => void;
  onEdit: () => void;
  onCancelEdit: () => void;
  onUpdate: (id: string, data: Partial<WatchedAddress>) => void;
  onRemove: (id: string) => void;
}) {
  const { status } = useCopyBotStore();
  const [label, setLabel] = useState(address.label || "");
  const [percentScale, setPercentScale] = useState(
    parseFloat(address.percentScale)
  );
  const [mirrorUsdOverride, setMirrorUsdOverride] = useState<string>(
    address.mirrorWhaleUsdPercentOverride != null && address.mirrorWhaleUsdPercentOverride !== ""
      ? String(parseFloat(address.mirrorWhaleUsdPercentOverride))
      : ""
  );
  const [mirrorUsdOverrideError, setMirrorUsdOverrideError] = useState<string>("");
  const [priceThreshold, setPriceThreshold] = useState(
    parseFloat(address.priceDeviationThreshold)
  );

  const handleSave = () => {
    const raw = mirrorUsdOverride.trim();
    let parsedOverride: number | null = null;
    if (raw !== "") {
      const n = Number(raw);
      if (!Number.isFinite(n)) {
        setMirrorUsdOverrideError("Enter a number, or leave blank to use global.");
        return;
      }
      if (n < 0 || n > 200) {
        setMirrorUsdOverrideError("Must be between 0 and 200, or blank for global.");
        return;
      }
      parsedOverride = n;
    }

    onUpdate(address.id, {
      label,
      // Backend expects numbers (schema will also coerce, but send correct types)
      percentScale,
      // Optional per-wallet override for MIRROR_WHALE_USD_PERCENT. Empty clears to global.
      mirrorWhaleUsdPercentOverride: parsedOverride,
      priceDeviationThreshold: priceThreshold,
    });
    onCancelEdit();
  };

  const totalPnl = parseFloat(address.stats?.totalPnl || "0");
  const globalMirrorUsdPct = status?.settings?.mirrorWhaleUsdPercent;
  const globalBuySizing = status?.settings?.buySizingMode;
  const globalSellSizing = status?.settings?.sellSizingMode;

  const overrideRaw = address.mirrorWhaleUsdPercentOverride;
  const hasUsdOverride = overrideRaw != null && String(overrideRaw).trim() !== "";
  const usdOverrideLabel = hasUsdOverride
    ? `${Number(overrideRaw).toFixed(2).replace(/\.00$/, "")}% (wallet)`
    : globalMirrorUsdPct != null
      ? `Global (${globalMirrorUsdPct}%)`
      : "Global";

  const shareMultLabel = `${Number(address.percentScale).toFixed(2).replace(/\.00$/, "")}%`;
  const shareMultActive = globalBuySizing === "MIRROR_WHALE_SIZE" || globalSellSizing === "MIRROR_WHALE_SIZE";
  const usdPctActive = globalBuySizing === "MIRROR_WHALE_USD_PERCENT" || globalSellSizing === "MIRROR_WHALE_USD_PERCENT";

  if (isEditing) {
    return (
      <div className="p-4 bg-slate-800 border-l-2 border-l-violet-500">
        <div className="flex items-center gap-2 mb-3">
          <span className="text-sm font-mono text-slate-200">
            {address.label || truncateAddress(address.address)}
          </span>
        </div>

        <div className="mb-3">
          <label className="text-xs text-slate-400 block mb-1">Name</label>
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="e.g., Whale #1"
            className="w-full px-2 py-1.5 bg-slate-900 border border-slate-600 rounded text-white text-sm focus:border-violet-500 focus:ring-1 focus:ring-violet-500 outline-none"
          />
          <p className="text-[11px] text-slate-500 mt-1">
            Display name used across Observed/Executed/Skipped/Positions. (Only affects UI labels.)
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3 mb-1">
          <div>
            <label className="text-xs text-slate-400 block mb-1">
              Shares multiplier (%)
            </label>
            <input
              type="number"
              value={percentScale}
              onChange={(e) => setPercentScale(Number(e.target.value))}
              min={1}
              max={100}
              className="w-full px-2 py-1.5 bg-slate-900 border border-slate-600 rounded text-white text-sm focus:border-violet-500 focus:ring-1 focus:ring-violet-500 outline-none"
            />
          </div>
          <div>
            <label className="text-xs text-slate-400 block mb-1">
              Max unfavorable price move (%)
            </label>
            <input
              type="number"
              value={priceThreshold}
              onChange={(e) => setPriceThreshold(Number(e.target.value))}
              min={0}
              max={100}
              step={0.5}
              className="w-full px-2 py-1.5 bg-slate-900 border border-slate-600 rounded text-white text-sm focus:border-violet-500 focus:ring-1 focus:ring-violet-500 outline-none"
            />
          </div>
        </div>

        <div className="mb-3 grid grid-cols-2 gap-3">
          <p className="text-[11px] text-slate-500 leading-snug">
            <span className="text-slate-300 font-medium">What it is:</span> Multiplies the whale&apos;s share size for this wallet.
            <br />
            <span className="text-slate-300 font-medium">When it applies:</span> Only when global sizing is{" "}
            <span className="text-slate-300">Mirror whale shares</span>.
            <br />
            <span className="text-slate-300 font-medium">Example:</span> 50% = buy/sell half their shares.
          </p>
          <p className="text-[11px] text-slate-500 leading-snug">
            BUY-only guardrail. If price moves against us by more than this %, we skip the BUY. (SELL/REDEEM ignore this.)
            Changing the global “Default Price Threshold” overwrites this value for all wallets.
          </p>
        </div>

        <div className="mb-3">
          <label className="text-xs text-slate-400 block mb-1">
            Mirror whale USD (%) override (this wallet)
          </label>
          <input
            type="text"
            value={mirrorUsdOverride}
            onChange={(e) => {
              const v = e.target.value;
              setMirrorUsdOverride(v);
              const trimmed = v.trim();
              if (trimmed === "") {
                setMirrorUsdOverrideError("");
                return;
              }
              const n = Number(trimmed);
              if (!Number.isFinite(n)) {
                setMirrorUsdOverrideError("Enter a number, or leave blank to use global.");
                return;
              }
              if (n < 0 || n > 200) {
                setMirrorUsdOverrideError("Must be between 0 and 200, or blank for global.");
                return;
              }
              setMirrorUsdOverrideError("");
            }}
            inputMode="decimal"
            placeholder="(blank = use global)"
            className="w-full px-2 py-1.5 bg-slate-900 border border-slate-600 rounded text-white text-sm focus:border-violet-500 focus:ring-1 focus:ring-violet-500 outline-none"
          />
          {mirrorUsdOverrideError && (
            <p className="text-[11px] text-red-400 mt-1">{mirrorUsdOverrideError}</p>
          )}
          <p className="text-[11px] text-slate-500 mt-1 leading-snug">
            <span className="text-slate-300 font-medium">What it is:</span> A per-wallet % of the whale&apos;s USD notional to mirror.
            <br />
            <span className="text-slate-300 font-medium">When it applies:</span> Only when global sizing is{" "}
            <span className="text-slate-300">Mirror whale USD (%)</span>.
            <br />
            <span className="text-slate-300 font-medium">If blank:</span> uses the global USD mirror %.
            <br />
            <span className="text-slate-300 font-medium">Tip:</span> set to <span className="text-slate-300">0</span> to disable USD% mirroring for this wallet.
          </p>
        </div>

        <div className="flex gap-2">
          <button
            onClick={onCancelEdit}
            className="flex-1 px-3 py-1.5 text-sm bg-slate-700 text-slate-200 rounded hover:bg-slate-600 transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            className="flex-1 px-3 py-1.5 text-sm bg-violet-600 text-white rounded hover:bg-violet-500 transition-colors shadow-lg shadow-violet-500/20"
          >
            Save
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`p-4 cursor-pointer transition-all duration-200 ${
        isSelected
          ? "bg-violet-900/20 border-l-2 border-l-violet-500"
          : "hover:bg-slate-700/30 border-l-2 border-l-transparent"
      }`}
      onClick={onSelect}
    >
      <div className="flex items-center justify-between">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <a
              href={`https://polymarket.com/profile/${address.proxyWallet || address.address}`}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="text-sm font-medium text-slate-100 truncate hover:text-violet-400 hover:underline transition-colors"
            >
              {address.label || truncateAddress(address.address)}
            </a>
            {!address.executionEnabled && (
              <span className="px-1.5 py-0.5 text-xs bg-amber-500/20 text-amber-400 rounded font-medium">
                Paused
              </span>
            )}
          </div>
          <div className="text-xs text-slate-400 mt-1">
            {address.stats?.totalTradesCount ?? 0} trades •{" "}
            {address.stats?.openPositionsCount ?? 0} positions
            {address.maxInvestedAmount && parseFloat(address.maxInvestedAmount) > 0 && (
              <> • <span className="text-cyan-400" title="Maximum capital invested at one time">Max: ${parseFloat(address.maxInvestedAmount).toFixed(2)}</span></>
            )}
          </div>
        </div>

        <div className="text-right">
          <div className={`text-sm font-semibold ${getPnlColor(totalPnl)}`}>
            {formatPnl(totalPnl)}
          </div>
          <div className="text-xs text-slate-400">
          Overrides:{" "}
          <span className="text-slate-200" title="Used when global sizing is Mirror whale shares">
            Shares {shareMultLabel}
          </span>{" "}
          <span className="text-slate-600">•</span>{" "}
          <span className="text-slate-200" title="Used when global sizing is Mirror whale USD (%)">
            USD mirror {usdOverrideLabel}
          </span>
          </div>
        </div>
      </div>

      {isSelected && (
      <div className="mt-3 pt-3 border-t border-slate-600/50">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3">
          <div className="bg-slate-900/40 border border-slate-700/40 rounded-lg p-3">
            <div className="text-xs text-slate-400 font-semibold mb-2">Wallet overrides</div>

            <div className="text-sm text-slate-200 flex items-center justify-between">
              <span title="Used when global sizing is Mirror whale shares">Shares multiplier</span>
              <span className="font-mono">
                {shareMultLabel}{" "}
                <span className={`text-xs ${shareMultActive ? "text-emerald-400" : "text-slate-500"}`}>
                  {shareMultActive ? "ACTIVE" : "inactive"}
                </span>
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1 leading-snug">
              Only applies when BUY/SELL sizing mode is <span className="text-slate-300">Mirror whale shares</span>.
            </div>

            <div className="mt-3 text-sm text-slate-200 flex items-center justify-between">
              <span title="Used when global sizing is Mirror whale USD (%)">USD mirror %</span>
              <span className="font-mono">
                {usdOverrideLabel}{" "}
                <span className={`text-xs ${usdPctActive ? "text-emerald-400" : "text-slate-500"}`}>
                  {usdPctActive ? "ACTIVE" : "inactive"}
                </span>
              </span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1 leading-snug">
              Used when BUY/SELL sizing mode is <span className="text-slate-300">Mirror whale USD (%)</span>. If blank, we use the global %.
            </div>
          </div>

          <div className="bg-slate-900/40 border border-slate-700/40 rounded-lg p-3">
            <div className="text-xs text-slate-400 font-semibold mb-2">BUY guardrail</div>
            <div className="text-sm text-slate-200 flex items-center justify-between">
              <span title="If price moves against us by more than this %, we skip the BUY">Max unfavorable move</span>
              <span className="font-mono">{Number(address.priceDeviationThreshold).toFixed(2).replace(/\.00$/, "")}%</span>
            </div>
            <div className="text-[11px] text-slate-500 mt-1 leading-snug">
              If the price moves against us beyond this threshold, we skip the BUY (SELL/REDEEM ignore this).
            </div>

            <div className="mt-3 pt-3 border-t border-slate-700/30">
              <div className="text-sm text-slate-200 flex items-center justify-between">
                <span title="Maximum capital invested at one time for this wallet">Max invested at once</span>
                <span className="font-mono text-cyan-400">
                  ${parseFloat(address.maxInvestedAmount || "0").toFixed(2)}
                </span>
              </div>
              <div className="text-[11px] text-slate-500 mt-1 leading-snug">
                Peak capital used by this wallet (high water mark). Helps estimate how much your execution address needs.
              </div>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onUpdate(address.id, {
                executionEnabled: !address.executionEnabled,
              });
            }}
            className={`flex-1 px-3 py-1.5 text-sm rounded font-medium transition-colors ${
              address.executionEnabled
                ? "bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 border border-amber-500/30"
                : "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30 border border-emerald-500/30"
            }`}
          >
            {address.executionEnabled ? "Pause" : "Resume"}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onEdit();
            }}
            className="px-3 py-1.5 text-sm bg-slate-700 text-slate-200 rounded hover:bg-slate-600 transition-colors"
          >
            Edit
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              if (confirm("Remove this address? Historical data will be preserved.")) {
                onRemove(address.id);
              }
            }}
            className="px-3 py-1.5 text-sm bg-red-500/20 text-red-300 rounded hover:bg-red-500/30 border border-red-500/30 transition-colors"
          >
            Remove
          </button>
        </div>
      </div>
      )}
    </div>
  );
}

function AddAddressForm({
  onClose,
  onAdd,
}: {
  onClose: () => void;
  onAdd: (address: string, label?: string) => Promise<void>;
}) {
  const [address, setAddress] = useState("");
  const [label, setLabel] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [validationError, setValidationError] = useState("");

  const isValidAddress = (addr: string) => {
    return /^0x[a-fA-F0-9]{40}$/.test(addr);
  };

  const handleAddressChange = (value: string) => {
    setAddress(value);
    if (value && !value.startsWith("0x")) {
      setValidationError("Address must start with 0x");
    } else if (value && value.length > 2 && !isValidAddress(value)) {
      setValidationError("Invalid address format (must be 42 characters)");
    } else {
      setValidationError("");
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!address || !isValidAddress(address)) {
      setValidationError("Please enter a valid wallet address (0x...)");
      return;
    }

    setIsSubmitting(true);
    try {
      await onAdd(address, label || undefined);
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="p-4 bg-slate-800 border-b border-slate-600/50"
    >
      <div className="mb-3">
        <label className="text-sm text-slate-300 block mb-1.5 font-medium">
          Wallet Address
        </label>
        <input
          type="text"
          value={address}
          onChange={(e) => handleAddressChange(e.target.value)}
          placeholder="0x..."
          className={`w-full px-3 py-2.5 bg-slate-900 border rounded-lg text-white placeholder-slate-500 focus:outline-none focus:ring-2 transition-colors font-mono text-sm ${
            validationError 
              ? "border-red-500 focus:ring-red-500 focus:border-red-500" 
              : "border-slate-600 focus:ring-violet-500 focus:border-violet-500"
          }`}
          required
        />
        {validationError ? (
          <p className="text-xs text-red-400 mt-1.5">{validationError}</p>
        ) : (
          <p className="text-xs text-slate-400 mt-1.5">
            Find the wallet address on their Polymarket profile URL
          </p>
        )}
      </div>

      <div className="mb-4">
        <label className="text-sm text-slate-300 block mb-1.5 font-medium">
          Name (optional)
        </label>
        <input
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="e.g., Whale #1"
          className="w-full px-3 py-2.5 bg-slate-900 border border-slate-600 rounded-lg text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-violet-500 focus:border-violet-500 transition-colors"
        />
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={onClose}
          className="flex-1 px-3 py-2.5 bg-slate-700 text-slate-200 rounded-lg hover:bg-slate-600 transition-colors font-medium"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSubmitting || !address || !isValidAddress(address)}
          className="flex-1 px-3 py-2.5 bg-violet-600 text-white rounded-lg hover:bg-violet-500 disabled:opacity-50 disabled:cursor-not-allowed transition-colors font-medium shadow-lg shadow-violet-500/20"
        >
          {isSubmitting ? "Adding..." : "Add Address"}
        </button>
      </div>
    </form>
  );
}

function truncateAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function formatPnl(value: number): string {
  const formatted = Math.abs(value).toFixed(2);
  return value >= 0 ? `+$${formatted}` : `-$${formatted}`;
}

function getPnlColor(value: number): string {
  if (value > 0) return "text-emerald-400";
  if (value < 0) return "text-red-400";
  return "text-slate-400";
}

