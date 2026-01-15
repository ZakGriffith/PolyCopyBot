import { z } from "zod";
import { config as dotenvConfig } from "dotenv";

dotenvConfig();

const envSchema = z.object({
  // Database
  DATABASE_URL: z.string().url(),
  DATABASE_POOL_SIZE: z.coerce.number().default(10),

  // Redis (for BullMQ)
  REDIS_URL: z.string().url().default("redis://localhost:6379"),

  // Polymarket API
  POLYMARKET_API_URL: z.string().url().default("https://clob.polymarket.com"),
  POLYMARKET_GAMMA_URL: z.string().url().default("https://gamma-api.polymarket.com"),
  POLYMARKET_API_KEY: z.string().optional(),
  POLYMARKET_API_SECRET: z.string().optional(),
  POLYMARKET_API_PASSPHRASE: z.string().optional(),

  // Execution Wallet
  EXECUTION_WALLET_ADDRESS: z.string().optional(),
  EXECUTION_WALLET_PRIVATE_KEY: z.string().optional(),
  POLYMARKET_PROXY_ADDRESS: z.string().optional(), // Your Polymarket proxy wallet address

  // Polygon RPC (Alchemy recommended)
  POLYGON_RPC_URL: z.string().url().default("https://polygon-rpc.com"),

  // Server
  PORT: z.coerce.number().default(3001),
  // Bind to IPv6 any-address by default so `localhost` works reliably on Windows/PowerShell (often resolves to ::1).
  // Most OSes treat this as dual-stack, so it also accepts IPv4 connections (e.g. 127.0.0.1).
  HOST: z.string().default("::"),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),

  // Safety
  DRY_RUN: z
    .string()
    .transform((v) => v === "true")
    .default("true"),
  MAX_TRADES_PER_MINUTE: z.coerce.number().default(20),
  EXECUTOR_CONCURRENCY: z.coerce.number().min(1).max(20).default(2),
  MAX_EXPOSURE_PER_MARKET: z.coerce.number().default(1000),
  MAX_OPEN_POSITIONS: z.coerce.number().default(50),
  DEFAULT_PERCENT_SCALE: z.coerce.number().min(1).max(100).default(100),
  DEFAULT_PRICE_DEVIATION_THRESHOLD: z.coerce.number().min(0).max(100).default(7),
  
  // Side-based execution strategy (based on analysis: SELL signals have ~69% win rate, BUY only ~15%)
  SELL_DEVIATION_MULTIPLIER: z.coerce.number().min(0).max(5).default(2), // SELL threshold = BUY threshold * this (more lenient)
  BUY_SIZE_MULTIPLIER: z.coerce.number().min(0.1).max(3).default(1), // Reduce BUY size if performance is poor

  // Balance-based position sizing
  ACCOUNT_BALANCE: z.coerce.number().default(100), // Starting balance in USD
  TRADE_PERCENT: z.coerce.number().min(0.1).max(100).default(2), // % of balance per trade
  MAX_MARKET_PERCENT: z.coerce.number().min(0.1).max(100).default(5), // Max % of balance per market

  // Rate Limits (conservative to share with other apps)
  READ_RATE_LIMIT_PER_SECOND: z.coerce.number().default(3),
  READ_RATE_LIMIT_PER_MINUTE: z.coerce.number().default(120),
  TRADE_RATE_LIMIT_PER_SECOND: z.coerce.number().default(1),
  TRADE_RATE_LIMIT_PER_MINUTE: z.coerce.number().default(20),

  // Polling (slower to reduce API calls)
  POLL_INTERVAL_MS: z.coerce.number().default(3000),
  PRICE_CACHE_TTL_MS: z.coerce.number().default(2000),
  MARKET_CACHE_TTL_MS: z.coerce.number().default(300000),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("❌ Invalid environment variables:");
  console.error(parsed.error.format());
  process.exit(1);
}

const env = parsed.data;

export const config = {
  env: env.NODE_ENV,
  isDev: env.NODE_ENV === "development",
  isProd: env.NODE_ENV === "production",
  isTest: env.NODE_ENV === "test",

  server: {
    port: env.PORT,
    host: env.HOST,
  },

  database: {
    url: env.DATABASE_URL,
    poolSize: env.DATABASE_POOL_SIZE,
  },

  redis: {
    url: env.REDIS_URL,
  },

  polymarket: {
    apiUrl: env.POLYMARKET_API_URL,
    gammaUrl: env.POLYMARKET_GAMMA_URL,
    apiKey: env.POLYMARKET_API_KEY,
    apiSecret: env.POLYMARKET_API_SECRET,
    apiPassphrase: env.POLYMARKET_API_PASSPHRASE,
  },

  wallet: {
    address: env.EXECUTION_WALLET_ADDRESS,
    privateKey: env.EXECUTION_WALLET_PRIVATE_KEY,
    proxyAddress: env.POLYMARKET_PROXY_ADDRESS,
  },

  polygon: {
    rpcUrl: env.POLYGON_RPC_URL,
  },

  safety: {
    dryRun: env.DRY_RUN,
    maxTradesPerMinute: env.MAX_TRADES_PER_MINUTE,
    executorConcurrency: env.EXECUTOR_CONCURRENCY,
    maxExposurePerMarket: env.MAX_EXPOSURE_PER_MARKET,
    maxOpenPositions: env.MAX_OPEN_POSITIONS,
    defaultPercentScale: env.DEFAULT_PERCENT_SCALE,
    defaultPriceDeviationThreshold: env.DEFAULT_PRICE_DEVIATION_THRESHOLD,
    // Side-based strategy (SELL signals perform better historically)
    sellDeviationMultiplier: env.SELL_DEVIATION_MULTIPLIER,
    buySizeMultiplier: env.BUY_SIZE_MULTIPLIER,
  },

  // Balance-based position sizing
  positionSizing: {
    accountBalance: env.ACCOUNT_BALANCE,
    tradePercent: env.TRADE_PERCENT,
    maxMarketPercent: env.MAX_MARKET_PERCENT,
  },

  rateLimits: {
    read: {
      perSecond: env.READ_RATE_LIMIT_PER_SECOND,
      perMinute: env.READ_RATE_LIMIT_PER_MINUTE,
    },
    trade: {
      perSecond: env.TRADE_RATE_LIMIT_PER_SECOND,
      perMinute: env.TRADE_RATE_LIMIT_PER_MINUTE,
    },
  },

  polling: {
    intervalMs: env.POLL_INTERVAL_MS,
    priceCacheTtlMs: env.PRICE_CACHE_TTL_MS,
    marketCacheTtlMs: env.MARKET_CACHE_TTL_MS,
  },
} as const;

export type Config = typeof config;

