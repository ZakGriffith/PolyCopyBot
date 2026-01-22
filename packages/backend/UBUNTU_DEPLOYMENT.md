# Polybot Ubuntu Deployment Guide

Complete guide to deploying your Polymarket copy trading bot on an Ubuntu server for 24/7 operation.

---

## Prerequisites

- Ubuntu 22.04 LTS server (or newer)
- RDP access to your server
- Your `.env` file from Windows (contains all your API keys and settings)

---

## Part 1: System Setup

### 1.1 Update System Packages

```bash
sudo apt update && sudo apt upgrade -y
```

### 1.2 Install Required Dependencies

```bash
# Install essential build tools
sudo apt install -y curl git build-essential

# Install Node.js 20.x (LTS)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Verify Node.js installation
node --version  # Should show v20.x.x
npm --version   # Should show 10.x.x

# Install Yarn
sudo npm install -g yarn

# Verify Yarn
yarn --version
```

### 1.3 Install PostgreSQL

```bash
# Install PostgreSQL
sudo apt install -y postgresql postgresql-contrib

# Start and enable PostgreSQL
sudo systemctl start postgresql
sudo systemctl enable postgresql

# Create database and user
sudo -u postgres psql << EOF
CREATE USER polybot WITH PASSWORD 'your_secure_password_here';
CREATE DATABASE polybot OWNER polybot;
GRANT ALL PRIVILEGES ON DATABASE polybot TO polybot;
\q
EOF

# Verify you can connect
psql -U polybot -d polybot -h localhost -c "SELECT 1;"
# Enter the password when prompted
```

### 1.4 Install Redis

```bash
# Install Redis
sudo apt install -y redis-server

# Start and enable Redis
sudo systemctl start redis-server
sudo systemctl enable redis-server

# Verify Redis is running
redis-cli ping
# Should return: PONG
```

### 1.5 Install PM2 (Process Manager)

```bash
sudo npm install -g pm2
```

---

## Part 2: Clone and Setup the Project

### 2.1 Clone the Repository

```bash
cd ~
git clone https://github.com/YOUR_USERNAME/polybot.git
cd polybot
```

**Or if transferring from Windows:**

```bash
# Create the directory
mkdir -p ~/polybot
cd ~/polybot

# Transfer files from Windows using SCP, SFTP, or copy via RDP
# Make sure to copy the entire project folder
```

### 2.2 Install Dependencies

```bash
cd ~/polybot
yarn install
```

### 2.3 Create the Environment File

Create the `.env` file in the backend package:

```bash
nano ~/polybot/packages/backend/.env
```

Paste your complete configuration (copy from your Windows `.env` file):

```env
# =============================================================================
# DATABASE
# =============================================================================
DATABASE_URL=postgresql://polybot:your_secure_password_here@localhost:5432/polybot
DATABASE_POOL_SIZE=10

# =============================================================================
# REDIS (for BullMQ job queue)
# =============================================================================
REDIS_URL=redis://localhost:6379

# =============================================================================
# POLYMARKET API
# =============================================================================
POLYMARKET_API_URL=https://clob.polymarket.com
POLYMARKET_GAMMA_URL=https://gamma-api.polymarket.com
POLYMARKET_WS_URL=wss://ws-subscriptions-clob.polymarket.com/ws/market
POLYMARKET_API_KEY=your_api_key_here
POLYMARKET_API_SECRET=your_api_secret_here
POLYMARKET_API_PASSPHRASE=your_passphrase_here

# =============================================================================
# EXECUTION WALLET
# =============================================================================
EXECUTION_WALLET_ADDRESS=0xYourWalletAddress
EXECUTION_WALLET_PRIVATE_KEY=your_private_key_here
POLYMARKET_PROXY_ADDRESS=0xYourPolymarketProxyAddress

# =============================================================================
# POLYGON RPC
# =============================================================================
POLYGON_RPC_URL=https://polygon-rpc.com

# =============================================================================
# SERVER
# =============================================================================
PORT=3001
HOST=0.0.0.0
NODE_ENV=production

# =============================================================================
# SAFETY SETTINGS
# =============================================================================
DRY_RUN=true
MAX_TRADES_PER_MINUTE=45
EXECUTOR_CONCURRENCY=4
MAX_EXPOSURE_PER_MARKET=1000
MAX_OPEN_POSITIONS=50
DEFAULT_PERCENT_SCALE=100
DEFAULT_PRICE_DEVIATION_THRESHOLD=7
EXECUTION_PRICE_MODE=CURRENT
BUY_MAX_SLIPPAGE_PCT=15

# Side-based strategy multipliers
SELL_DEVIATION_MULTIPLIER=2
BUY_SIZE_MULTIPLIER=1

# =============================================================================
# DRY RUN SIMULATION
# =============================================================================
ACCOUNT_BALANCE=500
DRY_RUN_START_BALANCE=500
TRADE_PERCENT=2
MAX_MARKET_PERCENT=5
DRY_RUN_LIVE_PRICES=true
DRY_RUN_ENFORCE_BALANCE=true

# =============================================================================
# RATE LIMITS
# =============================================================================
READ_RATE_LIMIT_PER_SECOND=10
READ_RATE_LIMIT_PER_MINUTE=400
TRADE_RATE_LIMIT_PER_SECOND=3
TRADE_RATE_LIMIT_PER_MINUTE=60

# =============================================================================
# POLLING
# =============================================================================
POLL_INTERVAL_MS=500
POLL_ADDRESS_CONCURRENCY=6
PRICE_CACHE_TTL_MS=2000
MARKET_CACHE_TTL_MS=300000

# =============================================================================
# TRADE STREAM (disabled - not useful for copy trading)
# =============================================================================
TRADE_STREAM_ENABLED=false
TRADE_STREAM_LOOKBACK_MINUTES=120
TRADE_STREAM_MAX_ASSETS=200
TRADE_STREAM_REFRESH_MINUTES=10
```

Save and exit: `Ctrl+X`, then `Y`, then `Enter`

### 2.4 Run Database Migrations

```bash
cd ~/polybot/packages/backend
npx drizzle-kit push
```

---

## Part 3: Build the Applications

### 3.1 Build the Backend

```bash
cd ~/polybot/packages/backend
yarn build
```

### 3.2 Build the Frontend

```bash
cd ~/polybot/packages/nextjs
yarn build
```

---

## Part 4: Configure PM2 for 24/7 Operation

### 4.1 Create PM2 Ecosystem File

```bash
nano ~/polybot/ecosystem.config.js
```

Paste:

```javascript
module.exports = {
  apps: [
    {
      name: "polybot-backend",
      cwd: "./packages/backend",
      script: "dist/index.js",
      interpreter: "node",
      env: {
        NODE_ENV: "production",
      },
      // Restart on crash
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5000,
      // Logging
      error_file: "./logs/backend-error.log",
      out_file: "./logs/backend-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      // Memory management
      max_memory_restart: "500M",
    },
    {
      name: "polybot-frontend",
      cwd: "./packages/nextjs",
      script: "node_modules/.bin/next",
      args: "start -p 3000",
      env: {
        NODE_ENV: "production",
      },
      autorestart: true,
      max_restarts: 10,
      restart_delay: 5000,
      error_file: "./logs/frontend-error.log",
      out_file: "./logs/frontend-out.log",
      merge_logs: true,
      log_date_format: "YYYY-MM-DD HH:mm:ss Z",
      max_memory_restart: "500M",
    },
  ],
};
```

Save and exit.

### 4.2 Create Log Directories

```bash
mkdir -p ~/polybot/packages/backend/logs
mkdir -p ~/polybot/packages/nextjs/logs
```

### 4.3 Start the Applications with PM2

```bash
cd ~/polybot
pm2 start ecosystem.config.js
```

### 4.4 Verify Both Apps are Running

```bash
pm2 status
```

You should see:

```
┌─────┬────────────────────┬─────────────┬─────────┬─────────┬──────────┬────────┬──────┬───────────┬──────────┬──────────┐
│ id  │ name               │ namespace   │ version │ mode    │ pid      │ uptime │ ↺    │ status    │ cpu      │ mem      │
├─────┼────────────────────┼─────────────┼─────────┼─────────┼──────────┼────────┼──────┼───────────┼──────────┼──────────┤
│ 0   │ polybot-backend    │ default     │ N/A     │ fork    │ 12345    │ 0s     │ 0    │ online    │ 0%       │ 50.0mb   │
│ 1   │ polybot-frontend   │ default     │ N/A     │ fork    │ 12346    │ 0s     │ 0    │ online    │ 0%       │ 80.0mb   │
└─────┴────────────────────┴─────────────┴─────────┴─────────┴──────────┴────────┴──────┴───────────┴──────────┴──────────┘
```

### 4.5 Save PM2 Configuration (Survives Reboot)

```bash
pm2 save
pm2 startup
```

The `pm2 startup` command will output a command you need to run with `sudo`. Copy and run that command.

---

## Part 5: Access Your Dashboard

### Via RDP

Open a web browser on your Ubuntu desktop and go to:

- **Dashboard**: `http://localhost:3000/copybot`
- **Backend API**: `http://localhost:3001/api/system/health`

### From Your Local Machine (Optional)

If you want to access the dashboard from your Windows machine:

1. **Find your Ubuntu server's IP address:**

   ```bash
   ip addr show | grep inet
   ```

2. **Open firewall ports (if using UFW):**

   ```bash
   sudo ufw allow 3000/tcp
   sudo ufw allow 3001/tcp
   ```

3. **Access from Windows browser:**
   - Dashboard: `http://YOUR_UBUNTU_IP:3000/copybot`

---

## Part 6: Useful PM2 Commands

```bash
# View status of all apps
pm2 status

# View logs (live)
pm2 logs

# View logs for specific app
pm2 logs polybot-backend
pm2 logs polybot-frontend

# Restart an app
pm2 restart polybot-backend
pm2 restart polybot-frontend

# Restart all apps
pm2 restart all

# Stop an app
pm2 stop polybot-backend

# Stop all apps
pm2 stop all

# Delete an app from PM2
pm2 delete polybot-backend

# Monitor resources (CPU, memory)
pm2 monit

# Flush logs
pm2 flush
```

---

## Part 7: Updating the Bot

When you need to update to a new version:

```bash
cd ~/polybot

# Stop the apps
pm2 stop all

# Pull latest code (if using git)
git pull

# Install any new dependencies
yarn install

# Rebuild
cd packages/backend && yarn build
cd ../nextjs && yarn build

# Run any new migrations
cd ~/polybot/packages/backend
npx drizzle-kit push

# Restart
cd ~/polybot
pm2 restart all

# Check status
pm2 status
pm2 logs
```

---

## Part 8: Troubleshooting

### Check if Services are Running

```bash
# PostgreSQL
sudo systemctl status postgresql

# Redis
sudo systemctl status redis-server

# PM2 apps
pm2 status
```

### View Logs

```bash
# Backend logs
pm2 logs polybot-backend --lines 100

# Frontend logs
pm2 logs polybot-frontend --lines 100

# Or read log files directly
tail -f ~/polybot/packages/backend/logs/backend-out.log
tail -f ~/polybot/packages/backend/logs/backend-error.log
```

### Common Issues

**1. Database connection error:**

```bash
# Check PostgreSQL is running
sudo systemctl status postgresql

# Test connection
psql -U polybot -d polybot -h localhost -c "SELECT 1;"
```

**2. Redis connection error:**

```bash
# Check Redis is running
redis-cli ping
```

**3. Port already in use:**

```bash
# Find what's using the port
sudo lsof -i :3001
sudo lsof -i :3000

# Kill if needed
sudo kill -9 <PID>
```

**4. Permission errors:**

```bash
# Fix ownership of project files
sudo chown -R $USER:$USER ~/polybot
```

**5. Out of memory:**

```bash
# Check memory usage
free -h

# Check PM2 memory usage
pm2 monit
```

---

## Part 9: Security Recommendations

### 9.1 Secure Your .env File

```bash
chmod 600 ~/polybot/packages/backend/.env
```

### 9.2 Configure Firewall

```bash
sudo ufw enable
sudo ufw allow ssh
sudo ufw allow 3000/tcp  # Frontend (only if needed externally)
sudo ufw allow 3001/tcp  # Backend API (only if needed externally)
sudo ufw status
```

### 9.3 Keep System Updated

```bash
# Set up automatic security updates
sudo apt install -y unattended-upgrades
sudo dpkg-reconfigure -plow unattended-upgrades
```

---

## Quick Reference Card

### Daily Commands

```bash
# Check bot status
pm2 status

# View live logs
pm2 logs

# Restart everything
pm2 restart all

# Access dashboard
http://localhost:3000/copybot
```

### Service Management

| Service    | Start                               | Stop                               | Status                               |
| ---------- | ----------------------------------- | ---------------------------------- | ------------------------------------ |
| PostgreSQL | `sudo systemctl start postgresql`   | `sudo systemctl stop postgresql`   | `sudo systemctl status postgresql`   |
| Redis      | `sudo systemctl start redis-server` | `sudo systemctl stop redis-server` | `sudo systemctl status redis-server` |
| Backend    | `pm2 start polybot-backend`         | `pm2 stop polybot-backend`         | `pm2 status`                         |
| Frontend   | `pm2 start polybot-frontend`        | `pm2 stop polybot-frontend`        | `pm2 status`                         |

### Important File Locations

| File          | Location                           |
| ------------- | ---------------------------------- |
| Backend .env  | `~/polybot/packages/backend/.env`  |
| Backend logs  | `~/polybot/packages/backend/logs/` |
| Frontend logs | `~/polybot/packages/nextjs/logs/`  |
| PM2 config    | `~/polybot/ecosystem.config.js`    |

---

Your bot will now run 24/7 and automatically restart if it crashes or if the server reboots!
