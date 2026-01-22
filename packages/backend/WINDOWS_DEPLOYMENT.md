# Polybot Windows Deployment Guide

Complete guide to deploying your Polymarket copy trading bot on a fresh Windows computer for 24/7 operation.

---

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Part 1: Install Required Software](#part-1-install-required-software)
3. [Part 2: Install Docker Desktop](#part-2-install-docker-desktop)
4. [Part 3: Set Up Database and Redis](#part-3-set-up-database-and-redis)
5. [Part 4: Clone and Setup the Project](#part-4-clone-and-setup-the-project)
6. [Part 5: Configure Environment](#part-5-configure-environment)
7. [Part 6: Build and Run](#part-6-build-and-run)
8. [Part 7: Configure Auto-Start on Boot](#part-7-configure-auto-start-on-boot)
9. [Part 8: Daily Operations](#part-8-daily-operations)
10. [Part 9: Troubleshooting](#part-9-troubleshooting)

---

## Prerequisites

- **Windows 10/11** (64-bit, Pro or Home)
- **8GB RAM minimum** (16GB recommended)
- **Admin access** to install software
- **Stable internet connection**
- Your Polymarket API credentials

---

## Part 1: Install Required Software

### 1.1 Install Git for Windows

1. Download Git from: https://git-scm.com/download/win
2. Run the installer
3. **Important settings during install:**
   - ✅ "Git from the command line and also from 3rd-party software"
   - ✅ "Checkout Windows-style, commit Unix-style line endings"
   - ✅ "Use Windows' default console window"
4. Click through the rest with defaults
5. **Verify installation** - Open a NEW PowerShell window:
   ```powershell
   git --version
   # Should show: git version 2.x.x
   ```

### 1.2 Install Node.js

1. Download Node.js **LTS version** (20.x) from: https://nodejs.org/
2. Run the installer
3. **Important settings:**
   - ✅ Check "Automatically install necessary tools"
4. Click through with defaults
5. **Verify installation** - Open a NEW PowerShell window:

   ```powershell
   node --version
   # Should show: v20.x.x

   npm --version
   # Should show: 10.x.x
   ```

### 1.3 Install Yarn

Open PowerShell **as Administrator** and run:

```powershell
npm install -g yarn
```

Verify:

```powershell
yarn --version
# Should show: 1.22.x or higher
```

### 1.4 Install PM2 (Process Manager)

```powershell
npm install -g pm2
npm install -g pm2-windows-startup
```

Verify:

```powershell
pm2 --version
# Should show: 5.x.x
```

---

## Part 2: Install Docker Desktop

Docker will run PostgreSQL and Redis in containers (much easier than installing them natively on Windows).

### 2.1 Enable WSL2 (Required for Docker)

1. Open PowerShell **as Administrator**
2. Run:
   ```powershell
   wsl --install
   ```
3. **Restart your computer** when prompted

After restart, if Ubuntu setup window appears:

- Create a username and password (you won't use this much, just remember it)
- Close the window when done

### 2.2 Install Docker Desktop

1. Download Docker Desktop from: https://www.docker.com/products/docker-desktop/
2. Run the installer
3. **Important settings:**
   - ✅ "Use WSL 2 instead of Hyper-V" (should be checked by default)
4. Click through with defaults
5. **Restart your computer** when prompted

### 2.3 Configure Docker Desktop

1. After restart, Docker Desktop should start automatically
2. If you see a "Docker Subscription Service Agreement", click **Accept**
3. Skip the sign-in (click "Continue without signing in" or "Skip")
4. Wait for Docker to fully start (whale icon in system tray should be stable, not animating)

### 2.4 Verify Docker is Running

Open PowerShell and run:

```powershell
docker --version
# Should show: Docker version 24.x.x or higher

docker run hello-world
# Should download and run a test container successfully
```

---

## Part 3: Set Up Database and Redis

### 3.1 Create a Docker Compose File

1. Create a folder for your database containers:

   ```powershell
   mkdir C:\polybot-services
   cd C:\polybot-services
   ```

2. Create the docker-compose file:

   ```powershell
   notepad docker-compose.yml
   ```

3. Paste this content and save:

```yaml
version: "3.8"

services:
  postgres:
    image: postgres:15
    container_name: polybot-postgres
    restart: always
    environment:
      POSTGRES_USER: polybot
      POSTGRES_PASSWORD: polybot_secure_password_2024
      POSTGRES_DB: polybot
    ports:
      - "5432:5432"
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U polybot"]
      interval: 10s
      timeout: 5s
      retries: 5

  redis:
    image: redis:7-alpine
    container_name: polybot-redis
    restart: always
    ports:
      - "6379:6379"
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

volumes:
  postgres_data:
  redis_data:
```

### 3.2 Start the Database Services

```powershell
cd C:\polybot-services
docker-compose up -d
```

### 3.3 Verify Services are Running

```powershell
docker ps
```

You should see two containers running:

```
CONTAINER ID   IMAGE             STATUS                   PORTS                    NAMES
xxxxxxxxxxxx   postgres:15       Up X minutes (healthy)   0.0.0.0:5432->5432/tcp   polybot-postgres
xxxxxxxxxxxx   redis:7-alpine    Up X minutes (healthy)   0.0.0.0:6379->6379/tcp   polybot-redis
```

### 3.4 Test Database Connection

```powershell
docker exec -it polybot-postgres psql -U polybot -d polybot -c "SELECT 1 as test;"
```

Should show:

```
 test
------
    1
(1 row)
```

### 3.5 Test Redis Connection

```powershell
docker exec -it polybot-redis redis-cli ping
```

Should show:

```
PONG
```

---

## Part 4: Clone and Setup the Project

### 4.1 Choose Your Project Location

Create a folder for your project (we'll use `C:\Users\YourName\polybot`):

```powershell
cd $HOME
git clone https://github.com/YOUR_USERNAME/polybot.git
cd polybot
```

Or if you have the code on a USB drive or another location:

```powershell
# Copy the entire folder to your home directory
Copy-Item -Path "D:\polybot" -Destination "$HOME\polybot" -Recurse
cd $HOME\polybot
```

### 4.2 Install Dependencies

```powershell
cd $HOME\polybot
yarn install
```

This will take a few minutes. Wait for it to complete.

---

## Part 5: Configure Environment

### 5.1 Create the Environment File

```powershell
cd $HOME\polybot\packages\backend
notepad .env
```

### 5.2 Paste Your Configuration

Copy and paste this template, filling in your actual values:

```env
# =============================================================================
# DATABASE (Docker PostgreSQL)
# =============================================================================
DATABASE_URL=postgresql://polybot:polybot_secure_password_2024@localhost:5432/polybot
DATABASE_POOL_SIZE=10

# =============================================================================
# REDIS (Docker Redis - for BullMQ job queue)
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
# SAFETY SETTINGS (start with these defaults)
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

Save and close Notepad.

### 5.3 Run Database Migrations

```powershell
cd $HOME\polybot\packages\backend
npx drizzle-kit push --force
```

When prompted, type `y` and press Enter.

---

## Part 6: Build and Run

### 6.1 Build the Backend

```powershell
cd $HOME\polybot\packages\backend
yarn build
```

### 6.2 Build the Frontend

```powershell
cd $HOME\polybot\packages\nextjs
yarn build
```

This will take a few minutes.

### 6.3 Create PM2 Ecosystem File

```powershell
cd $HOME\polybot
notepad ecosystem.config.js
```

Paste this content:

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
      interpreter: "node",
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

Save and close.

### 6.4 Create Log Directories

```powershell
mkdir $HOME\polybot\packages\backend\logs -Force
mkdir $HOME\polybot\packages\nextjs\logs -Force
```

### 6.5 Start the Bot with PM2

```powershell
cd $HOME\polybot
pm2 start ecosystem.config.js
```

### 6.6 Verify Everything is Running

```powershell
pm2 status
```

You should see:

```
┌─────┬────────────────────┬─────────┬─────────┬──────────┬────────┬──────┬───────────┐
│ id  │ name               │ mode    │ pid     │ uptime   │ ↺      │ status    │ cpu      │
├─────┼────────────────────┼─────────┼─────────┼──────────┼────────┼──────┼───────────┤
│ 0   │ polybot-backend    │ fork    │ 12345   │ 5s       │ 0      │ online    │ 0%       │
│ 1   │ polybot-frontend   │ fork    │ 12346   │ 5s       │ 0      │ online    │ 0%       │
└─────┴────────────────────┴─────────┴─────────┴──────────┴────────┴──────┴───────────┘
```

### 6.7 Access Your Dashboard

Open your web browser and go to:

- **Dashboard**: http://localhost:3000/copybot
- **Backend Health**: http://localhost:3001/api/system/health

---

## Part 7: Configure Auto-Start on Boot

This ensures everything starts automatically when Windows boots.

### 7.1 Save PM2 Process List

```powershell
pm2 save
```

### 7.2 Configure PM2 to Start on Boot

```powershell
pm2-startup install
```

This creates a Windows service that starts PM2 when Windows boots.

### 7.3 Configure Docker to Start on Boot

1. Open Docker Desktop
2. Click the **gear icon** (Settings) in the top right
3. Go to **General**
4. ✅ Check **"Start Docker Desktop when you sign in to Windows"**
5. Click **Apply & restart**

### 7.4 Test Auto-Start

1. **Restart your computer**
2. After login, wait 1-2 minutes for everything to start
3. Open PowerShell and verify:

```powershell
# Check Docker containers
docker ps
# Should show polybot-postgres and polybot-redis

# Check PM2 processes
pm2 status
# Should show polybot-backend and polybot-frontend as "online"
```

4. Open http://localhost:3000/copybot in your browser

---

## Part 8: Daily Operations

### 8.1 Quick Status Check

```powershell
# Check all services
pm2 status
docker ps
```

### 8.2 View Logs

```powershell
# Live logs (both apps)
pm2 logs

# Backend logs only
pm2 logs polybot-backend

# Frontend logs only
pm2 logs polybot-frontend

# Last 100 lines of backend
pm2 logs polybot-backend --lines 100
```

### 8.3 Restart Services

```powershell
# Restart everything
pm2 restart all

# Restart just backend
pm2 restart polybot-backend

# Restart just frontend
pm2 restart polybot-frontend
```

### 8.4 Stop Services

```powershell
# Stop everything
pm2 stop all

# Stop just backend
pm2 stop polybot-backend
```

### 8.5 Update the Bot

When you need to update to a new version:

```powershell
cd $HOME\polybot

# Stop the apps
pm2 stop all

# Pull latest code
git pull

# Install any new dependencies
yarn install

# Rebuild backend
cd packages\backend
yarn build

# Rebuild frontend
cd ..\nextjs
yarn build

# Run migrations
cd ..\backend
npx drizzle-kit push --force

# Restart everything
cd $HOME\polybot
pm2 restart all

# Check status
pm2 status
pm2 logs
```

---

## Part 9: Troubleshooting

### 9.1 Check if All Services are Running

```powershell
# Check Docker containers
docker ps

# Check PM2 processes
pm2 status

# Check if ports are in use
netstat -an | findstr "3000 3001 5432 6379"
```

### 9.2 Docker Issues

**Docker won't start:**

1. Make sure WSL2 is installed: `wsl --status`
2. Make sure virtualization is enabled in BIOS
3. Restart Docker Desktop

**Containers won't start:**

```powershell
cd C:\polybot-services
docker-compose down
docker-compose up -d
docker-compose logs
```

**Database connection error:**

```powershell
# Check if PostgreSQL container is running
docker ps | findstr postgres

# Check PostgreSQL logs
docker logs polybot-postgres

# Test connection
docker exec -it polybot-postgres psql -U polybot -d polybot -c "SELECT 1;"
```

**Redis connection error:**

```powershell
# Check if Redis container is running
docker ps | findstr redis

# Test connection
docker exec -it polybot-redis redis-cli ping
```

### 9.3 PM2 Issues

**Apps keep crashing:**

```powershell
# Check error logs
pm2 logs polybot-backend --err --lines 50

# Check if it's a memory issue
pm2 monit
```

**PM2 not starting on boot:**

```powershell
# Re-run startup configuration
pm2-startup install
pm2 save
```

### 9.4 Port Already in Use

```powershell
# Find what's using port 3000
netstat -ano | findstr :3000

# Find what's using port 3001
netstat -ano | findstr :3001

# Kill process by PID (replace 12345 with actual PID)
taskkill /F /PID 12345
```

### 9.5 Permission Errors

Run PowerShell **as Administrator** and try again.

### 9.6 Node/Yarn Not Found

Close and reopen PowerShell after installing Node.js. The PATH environment variable needs to refresh.

### 9.7 Reset Everything (Nuclear Option)

If nothing works, start fresh:

```powershell
# Stop and delete PM2 processes
pm2 delete all

# Stop and remove Docker containers
cd C:\polybot-services
docker-compose down -v

# Delete node_modules
cd $HOME\polybot
Remove-Item -Recurse -Force node_modules
Remove-Item -Recurse -Force packages\backend\node_modules
Remove-Item -Recurse -Force packages\nextjs\node_modules
Remove-Item -Recurse -Force packages\nextjs\.next

# Reinstall everything
yarn install

# Rebuild
cd packages\backend
yarn build
cd ..\nextjs
yarn build

# Restart containers
cd C:\polybot-services
docker-compose up -d

# Run migrations
cd $HOME\polybot\packages\backend
npx drizzle-kit push --force

# Start PM2
cd $HOME\polybot
pm2 start ecosystem.config.js
pm2 save
```

---

## Quick Reference Card

### Essential Commands

| Action         | Command           |
| -------------- | ----------------- |
| Check status   | `pm2 status`      |
| View live logs | `pm2 logs`        |
| Restart all    | `pm2 restart all` |
| Stop all       | `pm2 stop all`    |
| Check Docker   | `docker ps`       |

### Service Management

| Service           | Start                        | Stop                        | Status       |
| ----------------- | ---------------------------- | --------------------------- | ------------ |
| Docker containers | `docker-compose up -d`       | `docker-compose down`       | `docker ps`  |
| Backend           | `pm2 start polybot-backend`  | `pm2 stop polybot-backend`  | `pm2 status` |
| Frontend          | `pm2 start polybot-frontend` | `pm2 stop polybot-frontend` | `pm2 status` |

### Important Locations

| Item            | Location                                           |
| --------------- | -------------------------------------------------- |
| Project folder  | `C:\Users\YourName\polybot`                        |
| Backend .env    | `C:\Users\YourName\polybot\packages\backend\.env`  |
| Backend logs    | `C:\Users\YourName\polybot\packages\backend\logs\` |
| Frontend logs   | `C:\Users\YourName\polybot\packages\nextjs\logs\`  |
| Docker services | `C:\polybot-services\`                             |
| PM2 config      | `C:\Users\YourName\polybot\ecosystem.config.js`    |

### URLs

| Service      | URL                                     |
| ------------ | --------------------------------------- |
| Dashboard    | http://localhost:3000/copybot           |
| Backend API  | http://localhost:3001/api               |
| Health check | http://localhost:3001/api/system/health |

---

## Security Recommendations

1. **Never share your `.env` file** - It contains your private keys and API secrets
2. **Use a dedicated wallet** - Don't use your main wallet for the bot
3. **Start in dry run mode** - Test thoroughly before going live
4. **Keep Windows updated** - Enable automatic updates
5. **Use Windows Defender** - Keep it enabled and updated

---

Your bot is now configured to run 24/7 on Windows! It will automatically restart after crashes and after Windows reboots.

---

## Pulling Latest Updates from GitHub

When updates are pushed to the repository, follow these steps to update your local installation:

### Quick Update (Most Common)

```powershell
cd $HOME\polybot

# Stop the running services
pm2 stop all

# Pull latest changes
git pull origin main

# Install any new dependencies
yarn install

# Rebuild backend
cd packages\backend
yarn build

# Run any new database migrations
npx drizzle-kit push --force

# Rebuild frontend
cd ..\nextjs
yarn build

# Restart services
cd $HOME\polybot
pm2 restart all

# Verify everything is running
pm2 status
pm2 logs --lines 20
```

### If You Have Local Changes

If you've made local changes and get merge conflicts:

```powershell
cd $HOME\polybot

# Option 1: Stash your changes, pull, then reapply
git stash
git pull origin main
git stash pop

# Option 2: Discard local changes and force pull (WARNING: loses local edits)
git fetch origin
git reset --hard origin/main
```

### Verify the Update

After updating, check that everything is working:

1. **Check PM2 status**: `pm2 status` - Both apps should show "online"
2. **Check logs for errors**: `pm2 logs --lines 50`
3. **Open dashboard**: http://localhost:3000/copybot
4. **Check backend health**: http://localhost:3001/api/system/health

### Rollback if Something Goes Wrong

If an update causes issues:

```powershell
cd $HOME\polybot

# Stop services
pm2 stop all

# Find the previous commit
git log --oneline -10

# Rollback to a specific commit (replace abc1234 with the commit hash)
git checkout abc1234

# Rebuild and restart
cd packages\backend
yarn build
cd ..\nextjs
yarn build
cd $HOME\polybot
pm2 restart all
```
