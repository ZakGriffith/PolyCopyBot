import WebSocket from "ws";
import { db } from "../db/index.js";
import {
  observedTrades,
  positions,
  watchedAddresses,
  streamTrades,
} from "../db/schema.js";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { getPolymarketClient } from "./polymarket-client.js";
import { getWatcherService } from "./watcher.js";
import { config } from "../config/index.js";
import { PolymarketTrade } from "../types/index.js";

type MarketTradeMessage = {
  event_type?: string;
  asset_id?: string;
  market?: string;
  price?: string;
  side?: "BUY" | "SELL";
  size?: string;
  timestamp?: string | number;
  taker?: string;
  maker?: string;
  trader?: string;
  proxyWallet?: string;
  [key: string]: unknown;
};

const DEFAULT_WS_URL = "wss://ws-subscriptions-clob.polymarket.com/ws/";

export class TradeStreamService {
  private ws: WebSocket | null = null;
  private running = false;
  private reconnectAttempt = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private connected = false;
  private lastMessageAt: Date | null = null;
  private lastSubscribedAt: Date | null = null;
  private assetsCount = 0;
  private recentTrades: Array<{
    id: string;
    assetId: string;
    marketId: string;
    price: string;
    size: string;
    side: "BUY" | "SELL";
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
    rawData: MarketTradeMessage;
  }> = [];
  private maxRecentTrades = 200;

  async start(): Promise<void> {
    if (this.running) return;
    if (!config.tradeStream.enabled) {
      console.log("[TradeStream] Disabled via config");
      return;
    }
    this.running = true;
    await this.connect();
    this.startRefreshTimer();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  getStatus() {
    return {
      enabled: config.tradeStream.enabled,
      connected: this.connected,
      reconnectAttempt: this.reconnectAttempt,
      lastMessageAt: this.lastMessageAt,
      lastSubscribedAt: this.lastSubscribedAt,
      assetsCount: this.assetsCount,
    };
  }

  getRecentTrades(limit = 100) {
    return this.recentTrades.slice(0, Math.max(1, limit));
  }

  private async connect(): Promise<void> {
    const baseUrl = config.tradeStream.wsUrl || DEFAULT_WS_URL;
    const wsUrl =
      baseUrl.endsWith("/ws") || baseUrl.endsWith("/ws/")
        ? `${baseUrl.replace(/\/$/, "")}/market`
        : baseUrl;
    console.log(`[TradeStream] Connecting to ${wsUrl}`);

    this.ws = new WebSocket(wsUrl);

    this.ws.on("open", async () => {
      this.connected = true;
      this.reconnectAttempt = 0;
      await this.subscribeAssets();
    });

    this.ws.on("message", async (data) => {
      try {
        const raw = JSON.parse(String(data)) as MarketTradeMessage;
        this.lastMessageAt = new Date();
        await this.handleMessage(raw);
      } catch (error) {
        console.warn("[TradeStream] Failed to parse message", error);
      }
    });

    this.ws.on("close", () => {
      this.connected = false;
      console.warn("[TradeStream] Connection closed");
      this.scheduleReconnect();
    });

    this.ws.on("error", (error) => {
      this.connected = false;
      console.error("[TradeStream] Socket error", error);
      this.scheduleReconnect();
    });
  }

  private scheduleReconnect(): void {
    if (!this.running) return;
    if (this.reconnectTimer) return;

    const delayMs = Math.min(30000, 2000 * Math.pow(2, this.reconnectAttempt));
    this.reconnectAttempt += 1;
    console.log(`[TradeStream] Reconnecting in ${delayMs}ms`);
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      await this.connect();
    }, delayMs);
  }

  private async loadAssetIds(): Promise<string[]> {
    const lookbackMinutes = config.tradeStream.assetLookbackMinutes;
    const maxAssets = config.tradeStream.maxAssets;
    const since = new Date(Date.now() - lookbackMinutes * 60 * 1000);

    const openPositions = await db
      .select({ outcomeId: positions.outcomeId })
      .from(positions)
      .where(eq(positions.isOpen, true));

    const recentObserved = await db
      .select({ outcomeId: observedTrades.outcomeId })
      .from(observedTrades)
      .where(gte(observedTrades.createdAt, since))
      .orderBy(desc(observedTrades.createdAt))
      .limit(maxAssets * 2);

    const assets = new Set<string>();
    for (const row of openPositions) assets.add(row.outcomeId);
    for (const row of recentObserved) assets.add(row.outcomeId);

    return Array.from(assets).slice(0, maxAssets);
  }

  private startRefreshTimer(): void {
    const refreshMinutes = config.tradeStream.refreshMinutes;
    if (!refreshMinutes || refreshMinutes <= 0) return;
    this.refreshTimer = setInterval(
      () => {
        this.subscribeAssets().catch((error) =>
          console.warn("[TradeStream] Refresh subscribe failed", error),
        );
      },
      refreshMinutes * 60 * 1000,
    );
  }

  private async subscribeAssets(): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const assetIds = await this.loadAssetIds();
    if (assetIds.length === 0) {
      console.log("[TradeStream] No asset IDs to subscribe yet");
      return;
    }
    const payload = {
      type: "market",
      assets_ids: assetIds,
    };
    this.ws.send(JSON.stringify(payload));
    this.assetsCount = assetIds.length;
    this.lastSubscribedAt = new Date();
    console.log(`[TradeStream] Subscribed to ${assetIds.length} assets`);
  }

  private extractTraderAddress(msg: MarketTradeMessage): string | null {
    const raw =
      (msg.taker as string | undefined) ||
      (msg.maker as string | undefined) ||
      (msg.trader as string | undefined) ||
      (msg.proxyWallet as string | undefined);
    if (!raw) return null;
    const normalized = raw.toLowerCase();
    return normalized.startsWith("0x") ? normalized : null;
  }

  private async handleMessage(msg: MarketTradeMessage): Promise<void> {
    if (msg.event_type !== "last_trade_price") {
      return;
    }

    if (!msg.asset_id || !msg.market || !msg.price || !msg.size || !msg.side) {
      return;
    }

    // Update price cache with realtime data.
    const polymarket = getPolymarketClient();
    polymarket.updatePriceCache(msg.asset_id, String(msg.price), "mid");

    const executedAtMs = Number(msg.timestamp || Date.now());
    const executedAt = new Date(
      Number.isFinite(executedAtMs) ? executedAtMs : Date.now(),
    );

    const receivedAt = new Date();
    const tradeId = `${msg.asset_id}:${executedAtMs}:${msg.size}:${msg.price}`;
    const trader = this.extractTraderAddress(msg);
    const entry = {
      id: tradeId,
      assetId: String(msg.asset_id),
      marketId: String(msg.market),
      price: String(msg.price),
      size: String(msg.size),
      side: msg.side,
      executedAt: executedAt.toISOString(),
      receivedAt: receivedAt.toISOString(),
      trader,
      maker: msg.maker ? String(msg.maker) : null,
      taker: msg.taker ? String(msg.taker) : null,
      matchedWatchedAddress: null as {
        id: string;
        address: string;
        label: string | null;
        proxyWallet: string | null;
      } | null,
      rawData: msg,
    };
    this.recentTrades.unshift(entry);
    if (this.recentTrades.length > this.maxRecentTrades) {
      this.recentTrades = this.recentTrades.slice(0, this.maxRecentTrades);
    }

    if (!trader) {
      return;
    }

    try {
      await db
        .insert(streamTrades)
        .values({
          streamTradeId: tradeId,
          trader,
          maker: msg.maker ? String(msg.maker) : null,
          taker: msg.taker ? String(msg.taker) : null,
          marketId: String(msg.market),
          assetId: String(msg.asset_id),
          side: msg.side,
          price: String(msg.price),
          size: String(msg.size),
          executedAt,
          receivedAt,
          rawData: msg,
        })
        .onConflictDoNothing();
    } catch (error) {
      console.warn("[TradeStream] Failed to persist stream trade", error);
    }

    const matched = await db
      .select()
      .from(watchedAddresses)
      .where(
        and(
          eq(watchedAddresses.isActive, true),
          sql`(lower(${watchedAddresses.address}) = ${trader} OR lower(${watchedAddresses.proxyWallet}) = ${trader})`,
        ),
      )
      .limit(1);

    const address = matched[0];
    if (!address) return;

    entry.matchedWatchedAddress = {
      id: address.id,
      address: address.address,
      label: address.label,
      proxyWallet: address.proxyWallet,
    };

    const trade: PolymarketTrade = {
      id: tradeId,
      taker: trader,
      maker: msg.maker as string | undefined,
      market: String(msg.market),
      asset_id: String(msg.asset_id),
      side: msg.side,
      price: String(msg.price),
      size: String(msg.size),
      timestamp: executedAt.toISOString(),
    };

    const watcher = getWatcherService();
    await watcher.ingestTrade(trade, address, receivedAt);
  }
}

let streamInstance: TradeStreamService | null = null;

export function getTradeStreamService(): TradeStreamService {
  if (!streamInstance) {
    streamInstance = new TradeStreamService();
  }
  return streamInstance;
}
