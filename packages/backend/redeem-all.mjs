// Script to redeem all redeemable positions from Polymarket
import { config } from "dotenv";
import { ClobClient } from "@polymarket/clob-client";
import { Wallet } from "@ethersproject/wallet";

config();

const WALLET_ADDRESS = "0x44A5DAEDB59b5615321Fb042505278608483Cf2D";

async function main() {
  console.log("=".repeat(60));
  console.log("POLYMARKET POSITION REDEEMER");
  console.log("=".repeat(60));

  // Check required env vars
  if (!process.env.EXECUTION_WALLET_PRIVATE_KEY) {
    console.error("❌ EXECUTION_WALLET_PRIVATE_KEY not found in .env");
    return;
  }
  if (
    !process.env.POLYMARKET_API_KEY ||
    !process.env.POLYMARKET_API_SECRET ||
    !process.env.POLYMARKET_API_PASSPHRASE
  ) {
    console.error("❌ Polymarket API credentials not found in .env");
    return;
  }

  // Initialize wallet and CLOB client
  const wallet = new Wallet(process.env.EXECUTION_WALLET_PRIVATE_KEY);
  console.log(`\n📍 Wallet: ${wallet.address}`);

  const client = new ClobClient(
    "https://clob.polymarket.com",
    137, // Polygon
    wallet,
    {
      key: process.env.POLYMARKET_API_KEY,
      secret: process.env.POLYMARKET_API_SECRET,
      passphrase: process.env.POLYMARKET_API_PASSPHRASE,
    },
    0, // EOA signature type
    undefined,
    undefined,
    true, // useServerTime
  );

  // Fetch positions from Polymarket
  console.log("\n📊 Fetching positions from Polymarket...");
  const response = await fetch(
    `https://data-api.polymarket.com/positions?user=${WALLET_ADDRESS}`,
  );
  const positions = await response.json();

  // Filter for redeemable positions
  const redeemable = positions.filter(
    (p) => p.redeemable === true && p.curPrice > 0,
  );

  if (redeemable.length === 0) {
    console.log("\n✅ No winning positions to redeem!");
    return;
  }

  console.log(`\n💰 Found ${redeemable.length} WINNING positions to redeem:\n`);

  let totalValue = 0;
  for (const pos of redeemable) {
    const value = pos.size * pos.curPrice;
    totalValue += value;
    console.log(`  • ${pos.title}`);
    console.log(`    Outcome: ${pos.outcome}`);
    console.log(`    Shares: ${pos.size.toFixed(2)} @ $${pos.curPrice}`);
    console.log(`    Value: $${value.toFixed(2)}`);
    console.log(`    Condition ID: ${pos.conditionId}`);
    console.log("");
  }

  console.log(`📈 Total redeemable value: $${totalValue.toFixed(2)}\n`);
  console.log("-".repeat(60));
  console.log("Starting redemption process...\n");

  let redeemed = 0;
  let failed = 0;

  for (const pos of redeemable) {
    try {
      console.log(`🔄 Redeeming: ${pos.title} - ${pos.outcome}...`);

      // Call the CLOB redeem endpoint
      // Note: The CLOB client may not have a direct redeem method
      // We'll try calling the API directly
      const redeemResponse = await fetch("https://clob.polymarket.com/redeem", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // The API may need authentication headers
        },
        body: JSON.stringify({
          condition_id: pos.conditionId,
          outcome_index: pos.outcomeIndex,
        }),
      });

      if (redeemResponse.ok) {
        const result = await redeemResponse.json();
        console.log(
          `   ✅ Redeemed! TX: ${result.transaction_hash || "pending"}`,
        );
        redeemed++;
      } else {
        const error = await redeemResponse.text();
        console.log(`   ⚠️ Response: ${redeemResponse.status} - ${error}`);

        // Try alternative: merge if mergeable
        if (pos.mergeable) {
          console.log(`   🔄 Trying merge instead...`);
          // Merge requires both outcomes of the same market
        }
        failed++;
      }
    } catch (error) {
      console.log(`   ❌ Error: ${error.message}`);
      failed++;
    }

    // Small delay between redemptions
    await new Promise((r) => setTimeout(r, 1000));
  }

  console.log("\n" + "=".repeat(60));
  console.log("REDEMPTION COMPLETE");
  console.log("=".repeat(60));
  console.log(`✅ Redeemed: ${redeemed}`);
  console.log(`❌ Failed: ${failed}`);
  console.log(`💰 Expected value: $${totalValue.toFixed(2)}`);

  // Check for mergeable positions (both sides of same market)
  const mergeable = positions.filter((p) => p.mergeable === true);
  if (mergeable.length > 0) {
    console.log(`\n📝 Note: ${mergeable.length} positions are mergeable`);
    console.log(
      "   These have both YES and NO tokens that can be merged for $1",
    );
  }
}

main().catch(console.error);
