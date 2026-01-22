// Quick script to check wallet balances
import { config } from "dotenv";
import { Wallet } from "@ethersproject/wallet";
import { JsonRpcProvider } from "@ethersproject/providers";
import { Contract } from "@ethersproject/contracts";

config();

const USDC_E_ADDRESS = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174"; // USDC.e (bridged)
const USDC_NATIVE_ADDRESS = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"; // Native USDC

const ERC20_ABI = [
  "function balanceOf(address account) view returns (uint256)",
  "function symbol() view returns (string)",
];

async function main() {
  const privateKey = process.env.EXECUTION_WALLET_PRIVATE_KEY;
  const proxyAddress = process.env.PROXY_ADDRESS;

  if (!privateKey) {
    console.log("❌ EXECUTION_WALLET_PRIVATE_KEY not found in .env");
    return;
  }

  const provider = new JsonRpcProvider("https://polygon-rpc.com");
  const wallet = new Wallet(privateKey, provider);

  console.log("=".repeat(60));
  console.log("WALLET INFORMATION");
  console.log("=".repeat(60));
  console.log(`\n📍 EOA Wallet Address: ${wallet.address}`);
  console.log(
    `   View on Polygonscan: https://polygonscan.com/address/${wallet.address}`,
  );

  if (proxyAddress) {
    console.log(`\n📍 Proxy Address (from .env): ${proxyAddress}`);
    console.log(
      `   View on Polygonscan: https://polygonscan.com/address/${proxyAddress}`,
    );
  } else {
    console.log(`\n⚠️  No PROXY_ADDRESS configured in .env`);
  }

  // Check EOA balances
  console.log("\n" + "-".repeat(60));
  console.log("EOA WALLET BALANCES");
  console.log("-".repeat(60));

  const usdcE = new Contract(USDC_E_ADDRESS, ERC20_ABI, provider);
  const usdcNative = new Contract(USDC_NATIVE_ADDRESS, ERC20_ABI, provider);

  const [maticBalance, usdcEBalance, usdcNativeBalance] = await Promise.all([
    provider.getBalance(wallet.address),
    usdcE.balanceOf(wallet.address),
    usdcNative.balanceOf(wallet.address),
  ]);

  const maticFormatted = parseFloat(maticBalance.toString()) / 1e18;
  const usdcEFormatted = parseFloat(usdcEBalance.toString()) / 1e6;
  const usdcNativeFormatted = parseFloat(usdcNativeBalance.toString()) / 1e6;

  console.log(`\n💰 MATIC: ${maticFormatted.toFixed(4)} MATIC`);
  console.log(
    `💵 USDC.e (Polymarket uses this): ${usdcEFormatted.toFixed(2)} USDC`,
  );
  console.log(`💵 Native USDC: ${usdcNativeFormatted.toFixed(2)} USDC`);

  // If proxy address exists, check its balances too
  if (proxyAddress) {
    console.log("\n" + "-".repeat(60));
    console.log("PROXY WALLET BALANCES");
    console.log("-".repeat(60));

    const [proxyMatic, proxyUsdcE, proxyUsdcNative] = await Promise.all([
      provider.getBalance(proxyAddress),
      usdcE.balanceOf(proxyAddress),
      usdcNative.balanceOf(proxyAddress),
    ]);

    const proxyMaticFormatted = parseFloat(proxyMatic.toString()) / 1e18;
    const proxyUsdcEFormatted = parseFloat(proxyUsdcE.toString()) / 1e6;
    const proxyUsdcNativeFormatted =
      parseFloat(proxyUsdcNative.toString()) / 1e6;

    console.log(`\n💰 MATIC: ${proxyMaticFormatted.toFixed(4)} MATIC`);
    console.log(
      `💵 USDC.e (Polymarket uses this): ${proxyUsdcEFormatted.toFixed(2)} USDC`,
    );
    console.log(`💵 Native USDC: ${proxyUsdcNativeFormatted.toFixed(2)} USDC`);
  }

  console.log("\n" + "=".repeat(60));
  console.log("WHAT TO DO NEXT");
  console.log("=".repeat(60));

  if (usdcEFormatted > 0) {
    console.log(
      `\n✅ You have ${usdcEFormatted.toFixed(2)} USDC.e in your EOA wallet`,
    );
    console.log(
      "   → Import your private key into MetaMask/Rabby to transfer it",
    );
  }

  if (proxyAddress) {
    console.log("\n📝 To check Polymarket portfolio for proxy wallet:");
    console.log(`   → Visit: https://polymarket.com/profile/${proxyAddress}`);
  }

  console.log(
    "\n📝 To find your Polymarket proxy wallet (if you logged in via website):",
  );
  console.log(`   → Visit: https://polymarket.com`);
  console.log("   → Login with your wallet");
  console.log(
    "   → Go to Portfolio → the address shown there is your proxy wallet",
  );
}

main().catch(console.error);
