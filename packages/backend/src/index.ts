import { serve } from "@hono/node-server";
import { config } from "./config/index.js";
import app from "./api/index.js";
import { getWatcherService } from "./services/watcher.js";
import { getExecutorService } from "./services/executor.js";
import { getSystemService } from "./services/system.js";
import { getRedeemerService } from "./services/redeemer.js";
import { getTradeStreamService } from "./services/trade-stream.js";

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

  // Start the HTTP server
  serve(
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
  const shutdown = async (signal: string) => {
    console.log(`\n${signal} received. Shutting down gracefully...`);

    await watcher.stop();
    await executor.stop();
    await redeemer.stop();
    await tradeStream.stop();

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
