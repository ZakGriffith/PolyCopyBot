import { serve } from "@hono/node-server";
import { config } from "./config/index.js";
import app from "./api/index.js";
import { getWatcherService } from "./services/watcher.js";
import { getExecutorService } from "./services/executor.js";
import { getSystemService } from "./services/system.js";
import { getRedeemerService } from "./services/redeemer.js";
import { getTradeStreamService } from "./services/trade-stream.js";
import { getOnchainWatcherService } from "./services/onchain-watcher.js";

async function main() {
  console.log("🚀 Starting Polymarket Copy Trading Bot...");
  console.log(`   Environment: ${config.env}`);
  console.log(`   Dry Run Mode: ${config.safety.dryRun}`);

  // Initialize system state
  const system = getSystemService();
  await system.initialize();

  // Start the watcher service
  const watcher = getWatcherService();
  await watcher.start();

  // Start the executor service
  const executor = getExecutorService();
  await executor.start();

  // Start the auto-redemption service
  const redeemer = getRedeemerService();
  await redeemer.start();

  // Start the realtime trade stream (optional)
  const tradeStream = getTradeStreamService();
  await tradeStream.start();

  // Start the on-chain watcher (low-latency detection via Polygon WebSocket)
  const onchainWatcher = getOnchainWatcherService();
  await onchainWatcher.start();

  // Start the HTTP server
  const server = serve(
    {
      fetch: app.fetch,
      port: config.server.port,
      hostname: config.server.host,
    },
    (info) => {
      console.log(`\n✅ Server running at http://${info.address}:${info.port}`);
      console.log(`   API Docs: http://${info.address}:${info.port}/`);
      console.log(
        `   Health: http://${info.address}:${info.port}/api/system/health`,
      );
      console.log("\n📊 Dashboard: http://localhost:3000/copybot");
    },
  );

  // Graceful shutdown
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return; // Prevent double-shutdown
    shuttingDown = true;
    console.log(`\n${signal} received. Shutting down gracefully...`);

    // Hard timeout: force exit if shutdown takes too long (port must be released)
    const forceExit = setTimeout(() => {
      console.error("Shutdown timed out after 8s, forcing exit");
      process.exit(1);
    }, 8000);
    forceExit.unref();

    // Close HTTP server FIRST to release the port immediately
    try {
      server.close();
      console.log("HTTP server closed (port released)");
    } catch {
      // Ignore close errors
    }

    // Stop services in parallel (they're independent)
    await Promise.allSettled([
      watcher.stop(),
      executor.stop(),
      redeemer.stop(),
      tradeStream.stop(),
      onchainWatcher.stop(),
    ]);

    console.log("👋 Goodbye!");
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((error) => {
  console.error("❌ Failed to start server:", error);
  process.exit(1);
});
