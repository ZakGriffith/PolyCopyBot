import { db } from "../src/db/index.js";
import { executedTrades } from "../src/db/schema.js";
import { desc } from "drizzle-orm";

async function main() {
  const trades = await db
    .select({
      orderId: executedTrades.orderId,
      status: executedTrades.status,
      side: executedTrades.side,
      requestedPrice: executedTrades.requestedPrice,
      executedPrice: executedTrades.executedPrice,
      requestedSize: executedTrades.requestedSize,
      executedSize: executedTrades.executedSize,
      createdAt: executedTrades.createdAt,
    })
    .from(executedTrades)
    .orderBy(desc(executedTrades.createdAt))
    .limit(30);

  console.log("Recent executed trades (newest first):");
  console.log("=".repeat(100));

  for (const t of trades) {
    const isDryRun = t.orderId?.startsWith("dry-run-");
    console.log(
      `[${isDryRun ? "DRY" : "LIVE"}] ${t.side} | Status: ${t.status}`,
    );
    console.log(`  OrderID: ${t.orderId?.substring(0, 50)}...`);
    console.log(`  Price: ${t.requestedPrice} → ${t.executedPrice}`);
    console.log(`  Size: ${t.requestedSize} → ${t.executedSize}`);
    console.log(`  Date: ${t.createdAt}`);
    console.log("-".repeat(100));
  }

  // Count unique orderId patterns
  const allTrades = await db
    .select({ orderId: executedTrades.orderId })
    .from(executedTrades);
  const patterns = new Map<string, number>();

  for (const t of allTrades) {
    let pattern = "unknown";
    if (!t.orderId) {
      pattern = "null";
    } else if (t.orderId.startsWith("dry-run-")) {
      pattern = "dry-run-*";
    } else if (t.orderId.startsWith("order-")) {
      pattern = "order-*";
    } else if (t.orderId.match(/^[0-9a-f-]{36}$/i)) {
      pattern = "uuid";
    } else if (t.orderId.match(/^0x[0-9a-f]+$/i)) {
      pattern = "0x-hash";
    } else {
      pattern = "other: " + t.orderId.substring(0, 20);
    }
    patterns.set(pattern, (patterns.get(pattern) ?? 0) + 1);
  }

  console.log("\nOrderID pattern breakdown:");
  for (const [pattern, count] of patterns) {
    console.log(`  ${pattern}: ${count}`);
  }

  process.exit(0);
}

main().catch(console.error);
