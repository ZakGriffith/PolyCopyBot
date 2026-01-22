# Polymarket Copy Trading Bot

A production-ready, safety-first copy trading bot for Polymarket prediction markets. This system allows you to automatically replicate trades from successful traders while maintaining full control over risk parameters.

## 🎯 Features

- **Multi-Address Following**: Follow multiple Polymarket wallet addresses simultaneously
- **Percent-Scaled Sizing**: Configure 1-100% of source trade size per address
- **Price Deviation Protection**: BUY trades respect configurable price movement thresholds
- **Global Kill Switch**: Immediately halt all execution with one click
- **Dry Run Mode**: Test safely without placing real trades
- **Full Auditability**: Every trade, skip, and error is permanently recorded
- **Real-Time Dashboard**: Beautiful UI for monitoring and management

## 🏗️ Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         FRONTEND (Next.js)                       │
│                    Scaffold-ETH Dashboard UI                     │
└────────────────────────────┬────────────────────────────────────┘
                             │ REST API
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                         BACKEND (Node.js)                        │
│  ┌─────────────────┐    ┌─────────────────┐    ┌─────────────┐  │
│  │     Watcher     │───▶│   BullMQ Queue  │───▶│   Executor  │  │
│  │   (READ-ONLY)   │    │   (Redis)       │    │  (TRADES)   │  │
│  └────────┬────────┘    └─────────────────┘    └──────┬──────┘  │
│           │                                           │          │
│           ▼                                           ▼          │
│  ┌────────────────────────────────────────────────────────────┐  │
│  │              Polymarket API Client (Rate-Limited)          │  │
│  │                 Separate buckets: READ | TRADE             │  │
│  └────────────────────────────────────────────────────────────┘  │
└────────────────────────────┬────────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│                    PERSISTENCE (PostgreSQL)                      │
│  watched_addresses | observed_trades | executed_trades | ...    │
└─────────────────────────────────────────────────────────────────┘
```

### Components

#### 1. Watcher Service (READ-ONLY)

- Monitors Polymarket for trades by watched addresses
- Polls every 2-3 seconds (configurable)
- Normalizes trades into canonical format
- Deduplicates using idempotency keys
- Emits execution signals to queue
- **NEVER places trades**

#### 2. Execution Engine

- Receives trade signals from queue
- Validates all safety rules before execution
- Applies percent scaling
- Checks price deviation for BUY trades
- Executes trades via Polymarket API
- Records execution results
- Updates positions and P/L

#### 3. Centralized API Client

- All Polymarket calls go through single client
- Separate rate limiters for READ and TRADE
- Token bucket algorithm with backoff
- Caching for prices and market metadata

#### 4. Persistence Layer (PostgreSQL)

Tables:

- `watched_addresses` - Addresses being followed
- `observed_trades` - All trades seen from followed addresses
- `execution_intents` - Planned executions
- `executed_trades` - Successfully placed trades
- `skipped_trades` - Trades that were not executed (with reasons)
- `positions` - Current and historical positions
- `pnl_snapshots` - P/L history
- `system_errors` - Error log
- `system_state` - Kill switch and settings
- `market_cache` - Cached market metadata

## 🔐 Safety Model

### Non-Negotiable Safety Controls

1. **Global Kill Switch**
   - Immediately halts ALL new trade execution
   - Cancels queued executions
   - Does NOT liquidate positions
   - Observed trades continue to be recorded

2. **Price Movement Protection (BUY trades)**
   - Fetches current price before execution
   - Compares to source trade execution price
   - Skips if price moved unfavorably beyond threshold
   - SELL and REDEEM execute immediately (no price check)

3. **Rate Limiting**
   - Separate limits for read and trade operations
   - Default: 5 reads/second, 1 trade/second
   - Automatic backoff when limits approached

4. **Exposure Limits**
   - Max trades per minute
   - Max exposure per market
   - Max open positions

5. **Idempotency**
   - Every trade generates deterministic idempotency key
   - Prevents duplicate executions
   - Based on: source address, market, outcome, side, trade ID

6. **Dry Run Mode**
   - Default ON for safety
   - Simulates all operations without real trades
   - Perfect for testing

### Trade Skipping Reasons

| Reason                    | Description                  |
| ------------------------- | ---------------------------- |
| `PRICE_MOVED_UNFAVORABLY` | BUY price exceeded threshold |
| `KILL_SWITCH_ACTIVE`      | Global halt is active        |
| `ADDRESS_DISABLED`        | Address was removed          |
| `EXECUTION_DISABLED`      | Per-address execution paused |
| `RATE_LIMIT_EXCEEDED`     | Too many trades              |
| `MAX_EXPOSURE_REACHED`    | Market exposure limit hit    |
| `MAX_POSITIONS_REACHED`   | Position count limit hit     |
| `DUPLICATE_TRADE`         | Already executed this trade  |

## 🚀 Quick Start

### Prerequisites

- Node.js 20+
- Docker and Docker Compose
- Yarn

### 1. Start Infrastructure

```bash
# Start PostgreSQL and Redis
docker-compose up -d postgres redis
```

### 2. Configure Environment

```bash
cd packages/backend
cp env.example .env
# Edit .env with your settings
```

### 3. Setup Database

```bash
cd packages/backend
yarn install
yarn db:generate
yarn db:migrate
```

### 4. Start Backend

```bash
# Development mode with hot reload
yarn dev
```

### 5. Start Frontend

```bash
cd packages/nextjs
yarn install
yarn dev
```

### 6. Access Dashboard

Open http://localhost:3000/copybot

## ⚙️ Configuration

### Environment Variables

| Variable                            | Description                       | Default                  |
| ----------------------------------- | --------------------------------- | ------------------------ |
| `DATABASE_URL`                      | PostgreSQL connection string      | Required                 |
| `REDIS_URL`                         | Redis connection string           | `redis://localhost:6379` |
| `DRY_RUN`                           | Simulate trades without execution | `true`                   |
| `MAX_TRADES_PER_MINUTE`             | Rate limit for trade execution    | `10`                     |
| `MAX_EXPOSURE_PER_MARKET`           | Max USD per market                | `1000`                   |
| `MAX_OPEN_POSITIONS`                | Max concurrent positions          | `50`                     |
| `DEFAULT_PERCENT_SCALE`             | Default trade sizing (1-100%)     | `100`                    |
| `DEFAULT_PRICE_DEVIATION_THRESHOLD` | BUY price threshold (%)           | `2`                      |
| `POLL_INTERVAL_MS`                  | Trade polling interval            | `3000`                   |

### Polymarket API Credentials

For live trading, you need Polymarket API credentials:

```env
POLYMARKET_API_KEY=your_key
POLYMARKET_API_SECRET=your_secret
POLYMARKET_API_PASSPHRASE=your_passphrase
EXECUTION_WALLET_ADDRESS=0x...
EXECUTION_WALLET_PRIVATE_KEY=your_private_key
```

⚠️ **NEVER commit credentials to version control**

## 🔧 API Endpoints

### System

| Method | Endpoint                             | Description             |
| ------ | ------------------------------------ | ----------------------- |
| GET    | `/api/system/status`                 | System status and stats |
| GET    | `/api/system/settings`               | Current settings        |
| PATCH  | `/api/system/settings`               | Update settings         |
| POST   | `/api/system/kill-switch/activate`   | Activate kill switch    |
| POST   | `/api/system/kill-switch/deactivate` | Deactivate kill switch  |
| GET    | `/api/system/health`                 | Health check            |

### Addresses

| Method | Endpoint                             | Description                  |
| ------ | ------------------------------------ | ---------------------------- |
| GET    | `/api/addresses`                     | List watched addresses       |
| POST   | `/api/addresses`                     | Add new address              |
| PATCH  | `/api/addresses/:id`                 | Update address settings      |
| DELETE | `/api/addresses/:id`                 | Remove address (soft delete) |
| GET    | `/api/addresses/:id/observed-trades` | Trades observed for address  |
| GET    | `/api/addresses/:id/executed-trades` | Trades executed for address  |
| GET    | `/api/addresses/:id/positions`       | Positions for address        |

### Trades

| Method | Endpoint               | Description         |
| ------ | ---------------------- | ------------------- |
| GET    | `/api/trades/observed` | All observed trades |
| GET    | `/api/trades/executed` | All executed trades |
| GET    | `/api/trades/skipped`  | All skipped trades  |
| GET    | `/api/trades/stats`    | Trade statistics    |

### Positions

| Method | Endpoint                        | Description             |
| ------ | ------------------------------- | ----------------------- |
| GET    | `/api/positions`                | List positions          |
| GET    | `/api/positions/summary`        | Position summary        |
| POST   | `/api/positions/refresh-prices` | Refresh position prices |

## 🚢 Deployment

### Backend (Fly.io)

```bash
cd packages/backend
fly launch
fly secrets set DATABASE_URL="postgresql://..."
fly secrets set REDIS_URL="redis://..."
fly secrets set POLYMARKET_API_KEY="..."
fly deploy
```

### Frontend (Vercel)

```bash
cd packages/nextjs
vercel --prod
```

Set environment variable:

- `NEXT_PUBLIC_COPYBOT_API_URL` = your backend URL

### Database (Railway/Fly.io)

Use managed PostgreSQL from Railway, Fly.io, or Supabase.

## 🧪 Testing

### Dry Run Mode

1. Start with `DRY_RUN=true` (default)
2. Add watched addresses
3. Observe trades being detected
4. See simulated executions in logs/UI
5. Verify P/L calculations

### Enabling Live Trading

⚠️ **Only after thorough dry-run testing:**

1. Ensure you have Polymarket API credentials
2. Fund your execution wallet
3. Set conservative limits initially
4. Set `DRY_RUN=false`
5. Monitor closely

## 📊 Monitoring

### Dashboard Features

- Real-time P/L (global and per-address)
- Kill switch status with one-click toggle
- Watched addresses with execution toggles
- Recent executed trades with latency/slippage
- Skipped trades with reasons
- Position overview
- Rate limiter capacity

### Logs

The backend logs all important events:

```
[Watcher] Found 3 new trades for Top Trader
[Watcher] Created execution intent: abc-123 (BUY 0.5)
[Executor] Processing job: BUY 0.5 on market xyz
[Executor] Price check: source=0.45, current=0.48, deviation=6.67%
[Executor] Skipping trade: PRICE_MOVED_UNFAVORABLY
```

## 🛡️ Security Best Practices

1. **Use environment variables** for all secrets
2. **Enable dry run** for initial testing
3. **Set conservative limits** when starting live
4. **Monitor the dashboard** especially early on
5. **Use the kill switch** if anything looks wrong
6. **Never share** your private key or API credentials
7. **Review code** before deploying updates

## 📝 License

MIT

## 🤝 Contributing

1. Fork the repository
2. Create a feature branch
3. Make your changes
4. Add tests if applicable
5. Submit a pull request

## ⚠️ Disclaimer

This software is provided as-is for educational and experimental purposes. Trading prediction markets involves risk. Always:

- Test thoroughly in dry-run mode
- Start with small amounts
- Understand the risks involved
- Never risk more than you can afford to lose
