import "dotenv/config";
import { db } from "../src/db/index.js";
import { executedTrades, observedTrades, executionIntents } from "../src/db/schema.js";
import { desc, sql, eq } from "drizzle-orm";

async function main() {
  console.log("Looking for trades around 2:01:38 PM today...\n");

  // Get recent executed trades
  const trades = await db
    .select()
    .from(executedTrades)
    .orderBy(desc(executedTrades.executedAt))
    .limit(10);

  for (const trade of trades) {
    const executedAt = trade.executedAt ? new Date(trade.executedAt) : null;
    const timeStr = executedAt?.toLocaleTimeString() || "N/A";
    
    // Check if this is around 2:01 PM
    const hour = executedAt?.getHours();
    const minute = executedAt?.getMinutes();
    
    console.log("=".repeat(80));
    console.log(`Trade ID: ${trade.id}`);
    console.log(`Executed At: ${executedAt?.toLocaleString()} (${timeStr})`);
    console.log(`Side: ${trade.side}`);
    console.log(`Market ID: ${trade.marketId}`);
    console.log(`\nPRICES:`);
    console.log(`  Requested Price (whale/source): $${trade.requestedPrice}`);
    console.log(`  Executed Price (our execution): $${trade.executedPrice}`);
    console.log(`  Slippage: ${trade.slippage}%`);
    console.log(`\nSIZES:`);
    console.log(`  Requested Size: ${trade.requestedSize}`);
    console.log(`  Executed Size: ${trade.executedSize}`);
    console.log(`\nStatus: ${trade.status}`);
    console.log(`Order ID: ${trade.orderId}`);
    
    // Get the observed trade if available
    if (trade.observedTradeId) {
      const observed = await db
        .select()
        .from(observedTrades)
        .where(eq(observedTrades.id, trade.observedTradeId))
        .limit(1);
      
      if (observed[0]) {
        console.log(`\nOBSERVED TRADE:`);
        console.log(`  Observed At: ${observed[0].observedAt?.toLocaleString()}`);
        console.log(`  Whale Price: $${observed[0].price}`);
        console.log(`  Whale Size: ${observed[0].size}`);
        console.log(`  Current Price (at detection): $${observed[0].currentPrice}`);
      }
    }
    
    // Get the execution intent if available
    if (trade.executionIntentId) {
      const intent = await db
        .select()
        .from(executionIntents)
        .where(eq(executionIntents.id, trade.executionIntentId))
        .limit(1);
      
      if (intent[0]) {
        console.log(`\nEXECUTION INTENT:`);
        console.log(`  Created At: ${intent[0].createdAt?.toLocaleString()}`);
        console.log(`  Source Price: $${intent[0].sourcePrice}`);
        console.log(`  Price at Creation: $${intent[0].priceAtCreation}`);
        console.log(`  Scaled Size: ${intent[0].scaledSize}`);
      }
    }
    
    // Check raw response
    if (trade.rawResponse) {
      console.log(`\nRAW RESPONSE FROM API:`);
      console.log(JSON.stringify(trade.rawResponse, null, 2));
    }
    
    console.log("");
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("Error:", err);
  process.exit(1);
});
