import Link from "next/link";

import { API_URL } from "../../_utils/apiUrl";

type ObservedTrade = {
  id: string;
  sourceTradeId: string;
  marketId: string;
  marketSlug: string | null;
  marketQuestion: string | null;
  outcomeId: string;
  outcomeName: string | null;
  side: string;
  price: string;
  size: string;
  totalValue: string;
  executedAt: string;
  createdAt: string;
  watchedAddress?: {
    id: string;
    address: string;
    label: string | null;
    proxyWallet: string | null;
  };
};

export default async function ObservedTradePage({ params }: { params: { id: string } }) {
  const res = await fetch(`${API_URL}/api/trades/observed/${params.id}`, { cache: "no-store" });
  const json = await res.json();

  if (!json?.success) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900">
        <div className="relative max-w-3xl mx-auto px-4 py-10">
          <div className="mb-6">
            <Link href="/copybot/trades" className="text-slate-300 hover:text-white hover:underline">
              ← Back to executed trades
            </Link>
          </div>
          <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
            <h1 className="text-xl font-bold text-white mb-2">Observed trade</h1>
            <p className="text-slate-400 text-sm">{json?.error || "Not found"}</p>
          </div>
        </div>
      </div>
    );
  }

  const trade: ObservedTrade = json.data;
  const executedAt = trade.executedAt ? new Date(trade.executedAt) : null;

  const profile = trade.watchedAddress?.proxyWallet || trade.watchedAddress?.address || "";
  const profileUrl = profile ? `https://polymarket.com/profile/${profile}` : null;
  const eventUrl = trade.marketSlug ? `https://polymarket.com/event/${trade.marketSlug}` : `https://polymarket.com/event?c=${trade.marketId}`;

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900">
      <div className="relative max-w-3xl mx-auto px-4 py-10">
        <div className="mb-6 flex items-center justify-between gap-4">
          <Link href="/copybot/trades" className="text-slate-300 hover:text-white hover:underline">
            ← Back to executed trades
          </Link>
          <div className="text-slate-500 text-sm font-mono">Observed ID: {trade.id}</div>
        </div>

        <div className="bg-slate-900/50 backdrop-blur border border-slate-700/50 rounded-xl p-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 className="text-xl font-bold text-white">Triggering observed trade</h1>
              <p className="text-slate-400 text-sm">
                {executedAt ? executedAt.toLocaleString() : "—"}
              </p>
            </div>
            <span
              className={`px-2 py-1 rounded text-xs font-medium ${
                trade.side === "BUY"
                  ? "bg-emerald-500/20 text-emerald-400"
                  : trade.side === "SELL"
                  ? "bg-red-500/20 text-red-400"
                  : "bg-purple-500/20 text-purple-400"
              }`}
            >
              {trade.side}
            </span>
          </div>

          <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            <div className="bg-slate-800/40 border border-slate-700/40 rounded-lg p-4">
              <div className="text-slate-400 text-xs mb-1">Source address</div>
              <div className="text-white font-mono text-sm break-all">
                {trade.watchedAddress?.label || trade.watchedAddress?.address || "—"}
              </div>
              {profileUrl && (
                <a
                  href={profileUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-indigo-400 hover:text-indigo-300 hover:underline text-xs"
                >
                  View Polymarket profile
                </a>
              )}
            </div>

            <div className="bg-slate-800/40 border border-slate-700/40 rounded-lg p-4">
              <div className="text-slate-400 text-xs mb-1">Market</div>
              <div className="text-white break-words">
                {trade.marketQuestion || trade.marketId}
              </div>
              <div className="text-slate-400 text-xs mt-1">{trade.outcomeName || "—"}</div>
              <a
                href={eventUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-indigo-400 hover:text-indigo-300 hover:underline text-xs"
              >
                View Polymarket event
              </a>
            </div>

            <div className="bg-slate-800/40 border border-slate-700/40 rounded-lg p-4">
              <div className="text-slate-400 text-xs mb-1">Trade</div>
              <div className="text-white font-mono">
                Size: {Number(trade.size).toFixed(4)}
              </div>
              <div className="text-white font-mono">
                Price: ${Number(trade.price).toFixed(4)}
              </div>
              <div className="text-white font-mono">
                Value: ${Number(trade.totalValue).toFixed(4)}
              </div>
            </div>

            <div className="bg-slate-800/40 border border-slate-700/40 rounded-lg p-4">
              <div className="text-slate-400 text-xs mb-1">Identifiers</div>
              <div className="text-white font-mono text-xs break-all">sourceTradeId: {trade.sourceTradeId}</div>
              <div className="text-white font-mono text-xs break-all">marketId: {trade.marketId}</div>
              <div className="text-white font-mono text-xs break-all">outcomeId: {trade.outcomeId}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

