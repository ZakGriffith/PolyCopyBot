// Script to redeem positions directly on-chain via CTF contract
import { config } from "dotenv";
import { Wallet } from "@ethersproject/wallet";
import { JsonRpcProvider } from "@ethersproject/providers";
import { Contract } from "@ethersproject/contracts";

config();

const WALLET_ADDRESS = "0x44A5DAEDB59b5615321Fb042505278608483Cf2D";

// Polymarket CTF Exchange contract on Polygon
const CTF_EXCHANGE = "0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E";
// Conditional Tokens Framework contract
const CTF_CONTRACT = "0x4D97DCd97eC945f40cF65F87097ACe5EA0476045";
// USDC.e on Polygon
const USDC_E = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";

// CTF ABI for redemption
const CTF_ABI = [
  "function redeemPositions(address collateralToken, bytes32 parentCollectionId, bytes32 conditionId, uint256[] indexSets) external",
  "function balanceOf(address owner, uint256 positionId) view returns (uint256)",
  "function getOutcomeSlotCount(bytes32 conditionId) view returns (uint256)",
  "function payoutNumerators(bytes32 conditionId, uint256 outcomeIndex) view returns (uint256)",
  "function payoutDenominator(bytes32 conditionId) view returns (uint256)",
];

// ERC20 ABI
const ERC20_ABI = [
  "function balanceOf(address account) view returns (uint256)",
];

async function main() {
  console.log("=".repeat(60));
  console.log("POLYMARKET ON-CHAIN REDEEMER");
  console.log("=".repeat(60));

  if (!process.env.EXECUTION_WALLET_PRIVATE_KEY) {
    console.error("❌ EXECUTION_WALLET_PRIVATE_KEY not found");
    return;
  }

  // Connect to Polygon
  const provider = new JsonRpcProvider("https://polygon-rpc.com");
  const wallet = new Wallet(process.env.EXECUTION_WALLET_PRIVATE_KEY, provider);

  console.log(`\n📍 Wallet: ${wallet.address}`);

  // Check initial USDC balance
  const usdc = new Contract(USDC_E, ERC20_ABI, provider);
  const initialBalance = await usdc.balanceOf(wallet.address);
  console.log(
    `💵 Initial USDC.e: ${(parseFloat(initialBalance.toString()) / 1e6).toFixed(2)}`,
  );

  // Connect to CTF contract
  const ctf = new Contract(CTF_CONTRACT, CTF_ABI, wallet);

  // Fetch redeemable positions from Polymarket API
  console.log("\n📊 Fetching positions from Polymarket...");
  const response = await fetch(
    `https://data-api.polymarket.com/positions?user=${WALLET_ADDRESS}`,
  );
  const positions = await response.json();

  // Filter for redeemable winning positions
  const redeemable = positions.filter(
    (p) => p.redeemable === true && p.curPrice > 0,
  );

  if (redeemable.length === 0) {
    console.log("\n✅ No winning positions to redeem!");
    return;
  }

  console.log(`\n💰 Found ${redeemable.length} winning positions:\n`);

  for (const pos of redeemable) {
    console.log(`  • ${pos.title} - ${pos.outcome}`);
    console.log(`    Shares: ${pos.size.toFixed(4)}`);
    console.log(`    Condition: ${pos.conditionId}`);
    console.log(`    Outcome Index: ${pos.outcomeIndex}`);
  }

  console.log("\n" + "-".repeat(60));
  console.log("Attempting redemptions...\n");

  // The parentCollectionId for root positions is bytes32(0)
  const parentCollectionId =
    "0x0000000000000000000000000000000000000000000000000000000000000000";

  let redeemed = 0;
  let failed = 0;

  for (const pos of redeemable) {
    try {
      console.log(`🔄 Redeeming: ${pos.title} - ${pos.outcome}...`);

      // Check if market is resolved and we're the winner
      const outcomeSlotCount = await ctf.getOutcomeSlotCount(pos.conditionId);
      console.log(`   Outcome slots: ${outcomeSlotCount}`);

      // Check payout info
      try {
        const payoutDenom = await ctf.payoutDenominator(pos.conditionId);
        const payoutNum = await ctf.payoutNumerators(
          pos.conditionId,
          pos.outcomeIndex,
        );
        console.log(`   Payout: ${payoutNum}/${payoutDenom}`);

        if (payoutDenom.eq(0)) {
          console.log(`   ⏳ Market not yet resolved on-chain`);
          failed++;
          continue;
        }
      } catch (e) {
        console.log(
          `   ⏳ Payout info not available - market may not be resolved on-chain yet`,
        );
        failed++;
        continue;
      }

      // Create indexSets for redemption
      // For binary markets: indexSet for outcome 0 = 1 (binary 01), outcome 1 = 2 (binary 10)
      const indexSet = pos.outcomeIndex === 0 ? 1 : 2;

      console.log(`   Calling redeemPositions with indexSet: [${indexSet}]...`);

      // Estimate gas first
      try {
        const gasEstimate = await ctf.estimateGas.redeemPositions(
          USDC_E,
          parentCollectionId,
          pos.conditionId,
          [indexSet],
        );
        console.log(`   Gas estimate: ${gasEstimate.toString()}`);

        // Execute redemption
        const tx = await ctf.redeemPositions(
          USDC_E,
          parentCollectionId,
          pos.conditionId,
          [indexSet],
          { gasLimit: gasEstimate.mul(120).div(100) }, // 20% buffer
        );

        console.log(`   ⏳ TX submitted: ${tx.hash}`);
        const receipt = await tx.wait();
        console.log(`   ✅ Confirmed in block ${receipt.blockNumber}!`);
        redeemed++;
      } catch (gasError) {
        console.log(`   ❌ Gas estimation failed: ${gasError.message}`);

        // This might mean we don't have tokens or market isn't resolved
        if (gasError.message.includes("execution reverted")) {
          console.log(
            `   💡 This likely means the market hasn't been resolved on-chain yet`,
          );
          console.log(
            `   💡 Or the CTF contract needs to be triggered by Polymarket first`,
          );
        }
        failed++;
      }
    } catch (error) {
      console.log(`   ❌ Error: ${error.message}`);
      failed++;
    }

    // Delay between transactions
    await new Promise((r) => setTimeout(r, 2000));
  }

  // Check final balance
  const finalBalance = await usdc.balanceOf(wallet.address);
  const gained =
    (parseFloat(finalBalance.toString()) -
      parseFloat(initialBalance.toString())) /
    1e6;

  console.log("\n" + "=".repeat(60));
  console.log("REDEMPTION COMPLETE");
  console.log("=".repeat(60));
  console.log(`✅ Redeemed: ${redeemed}`);
  console.log(`❌ Failed: ${failed}`);
  console.log(
    `💵 Initial USDC.e: ${(parseFloat(initialBalance.toString()) / 1e6).toFixed(2)}`,
  );
  console.log(
    `💵 Final USDC.e: ${(parseFloat(finalBalance.toString()) / 1e6).toFixed(2)}`,
  );
  console.log(`💰 Gained: $${gained.toFixed(2)}`);

  if (failed > 0) {
    console.log("\n⚠️  Some redemptions failed.");
    console.log(
      "   This usually means Polymarket hasn't triggered the on-chain",
    );
    console.log(
      "   resolution yet. Try again later or redeem via polymarket.com",
    );
  }
}

main().catch(console.error);
