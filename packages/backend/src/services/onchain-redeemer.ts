import { Wallet } from "@ethersproject/wallet";
import { JsonRpcProvider } from "@ethersproject/providers";
import { Contract } from "@ethersproject/contracts";
import { config } from "../config/index.js";

// Polygon contract addresses
const CTF_CONTRACT = "0x4D97DCd97eC945f40cF65F87097ACe5EA0476045"; // Conditional Tokens Framework
// USDC.e (Bridged USDC) - THIS IS WHAT POLYMARKET USES AS COLLATERAL
// NOT to be confused with native USDC (0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359)
const USDC_E_ADDRESS = "0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174";
const ZERO_PARENT =
  "0x0000000000000000000000000000000000000000000000000000000000000000";

// Polygon RPC endpoints - configured RPC first, then fallbacks
const getDefaultRpcEndpoints = () => [
  config.polygon.rpcUrl, // Alchemy or configured RPC
  "https://polygon-rpc.com",
  "https://rpc-mainnet.maticvigil.com",
];

// ABIs
const CTF_ABI = [
  "function redeemPositions(address collateralToken, bytes32 parentCollectionId, bytes32 conditionId, uint256[] indexSets) external",
  "function payoutDenominator(bytes32 conditionId) view returns (uint256)",
  "function payoutNumerators(bytes32 conditionId, uint256 outcomeIndex) view returns (uint256)",
];

const ERC20_ABI = [
  "function balanceOf(address account) view returns (uint256)",
];

interface PolymarketPosition {
  proxyWallet: string;
  asset: string;
  conditionId: string;
  size: number;
  avgPrice: number;
  currentValue: number;
  curPrice: number;
  redeemable: boolean;
  mergeable: boolean;
  title: string;
  slug: string;
  outcome: string;
  outcomeIndex: number;
}

interface RedemptionResult {
  conditionId: string;
  title: string;
  outcome: string;
  shares: number;
  success: boolean;
  txHash?: string;
  error?: string;
  usdcRedeemed?: number;
}

/**
 * On-Chain Redeemer Service
 *
 * Fetches positions directly from Polymarket's API and redeems
 * winning positions on-chain via the CTF smart contract.
 */
export class OnChainRedeemerService {
  private provider: JsonRpcProvider | null = null;
  private wallet: Wallet | null = null;
  private ctf: Contract | null = null;
  private usdc: Contract | null = null;

  /**
   * Initialize the on-chain connection
   */
  private async init(): Promise<boolean> {
    if (this.wallet && this.ctf) return true;

    if (!config.wallet.privateKey) {
      console.error("[OnChainRedeemer] No private key configured");
      return false;
    }

    // Try each RPC endpoint until one works
    for (const rpcUrl of getDefaultRpcEndpoints()) {
      try {
        console.log(`[OnChainRedeemer] Trying RPC: ${rpcUrl}`);
        this.provider = new JsonRpcProvider(rpcUrl);

        // Test the connection
        await this.provider.getBlockNumber();

        this.wallet = new Wallet(config.wallet.privateKey, this.provider);
        this.ctf = new Contract(CTF_CONTRACT, CTF_ABI, this.wallet);
        this.usdc = new Contract(USDC_E_ADDRESS, ERC20_ABI, this.provider);

        console.log(`[OnChainRedeemer] Connected via ${rpcUrl}`);
        console.log(`[OnChainRedeemer] Wallet: ${this.wallet.address}`);
        return true;
      } catch (error) {
        console.warn(`[OnChainRedeemer] RPC ${rpcUrl} failed, trying next...`);
      }
    }

    console.error("[OnChainRedeemer] All RPC endpoints failed");
    return false;
  }

  /**
   * Fetch all positions from Polymarket's Data API for a wallet
   */
  async fetchWalletPositions(
    walletAddress?: string,
  ): Promise<PolymarketPosition[]> {
    const address = walletAddress || config.wallet.address;
    if (!address) {
      console.error("[OnChainRedeemer] No wallet address");
      return [];
    }

    try {
      const url = `https://data-api.polymarket.com/positions?user=${address}`;
      const response = await fetch(url);

      if (!response.ok) {
        throw new Error(`API returned ${response.status}`);
      }

      const raw = (await response.json()) as any;
      const positions = (Array.isArray(raw) ? raw : raw?.value) as unknown;
      const typed = (
        Array.isArray(positions) ? positions : []
      ) as PolymarketPosition[];
      console.log(
        `[OnChainRedeemer] Found ${typed.length} positions for ${address}`,
      );
      return typed;
    } catch (error) {
      console.error("[OnChainRedeemer] Error fetching positions:", error);
      return [];
    }
  }

  /**
   * Get redeemable winning positions
   */
  async getRedeemablePositions(
    walletAddress?: string,
  ): Promise<PolymarketPosition[]> {
    const allPositions = await this.fetchWalletPositions(walletAddress);

    // Filter for redeemable positions with value (winners)
    const redeemable = allPositions.filter(
      (p) => p.redeemable === true && p.curPrice > 0 && p.size > 0,
    );

    console.log(
      `[OnChainRedeemer] ${redeemable.length} redeemable winning positions`,
    );
    return redeemable;
  }

  /**
   * Check if a market is resolved on-chain
   */
  async isMarketResolvedOnChain(conditionId: string): Promise<boolean> {
    if (!(await this.init())) return false;

    try {
      const denominator = await this.ctf!.payoutDenominator(conditionId);
      return denominator.gt(0);
    } catch (error) {
      console.error(
        `[OnChainRedeemer] Error checking resolution for ${conditionId}:`,
        error,
      );
      return false;
    }
  }

  /**
   * Redeem a single position on-chain using raw transaction broadcast
   * (ethers.js sendTransaction has issues with some RPCs, so we use fetch directly)
   */
  async redeemPosition(
    position: PolymarketPosition,
  ): Promise<RedemptionResult> {
    const result: RedemptionResult = {
      conditionId: position.conditionId,
      title: position.title,
      outcome: position.outcome,
      shares: position.size,
      success: false,
    };

    if (!(await this.init())) {
      result.error = "Failed to initialize on-chain connection";
      return result;
    }

    try {
      // Check if market is resolved on-chain
      const isResolved = await this.isMarketResolvedOnChain(
        position.conditionId,
      );
      if (!isResolved) {
        result.error = "Market not yet resolved on-chain";
        return result;
      }

      // Calculate index set for the outcome
      // For binary markets: outcome 0 = indexSet 1, outcome 1 = indexSet 2
      const indexSet = position.outcomeIndex === 0 ? 1 : 2;

      console.log(
        `[OnChainRedeemer] Redeeming ${position.size.toFixed(2)} shares of "${position.title}" - ${position.outcome}`,
      );
      console.log(
        `[OnChainRedeemer] Condition: ${position.conditionId}, IndexSet: ${indexSet}`,
      );

      // Get USDC balance before
      const balanceBefore = await this.usdc!.balanceOf(this.wallet!.address);

      // Build transaction manually (ethers.js sendTransaction has issues with some RPCs)
      // IMPORTANT: use the pending nonce so sequential redemptions don't collide while prior txs are still pending.
      const nonce = await this.provider!.getTransactionCount(
        this.wallet!.address,
        "pending",
      );

      // Polygon can be very sensitive to replacement rules; bump gas price slightly to avoid
      // "replacement transaction underpriced" if something else is pending with same nonce.
      const gasPrice = await this.provider!.getGasPrice();
      const bumpedGasPrice = gasPrice.mul(12).div(10); // +20%
      const data = this.ctf!.interface.encodeFunctionData("redeemPositions", [
        USDC_E_ADDRESS,
        ZERO_PARENT,
        position.conditionId,
        [indexSet],
      ]);

      const tx = {
        to: CTF_CONTRACT,
        data: data,
        nonce: nonce,
        gasLimit: 200000,
        gasPrice: bumpedGasPrice,
        chainId: 137,
      };

      // Sign the transaction
      const signedTx = await this.wallet!.signTransaction(tx);

      // Broadcast via raw fetch (bypasses ethers.js response parsing issues)
      const rpcUrl = config.polygon.rpcUrl;
      const response = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "eth_sendRawTransaction",
          params: [signedTx],
          id: 1,
        }),
      });

      const rpcResult = (await response.json()) as any;

      if (rpcResult.error) {
        throw new Error(rpcResult.error.message || "RPC error");
      }

      result.txHash = rpcResult.result;
      console.log(`[OnChainRedeemer] TX submitted: ${result.txHash}`);

      // Wait for confirmation by polling
      let confirmed = false;
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const txReceipt = await this.provider!.getTransactionReceipt(
          result.txHash!,
        );
        if (txReceipt && txReceipt.blockNumber) {
          console.log(
            `[OnChainRedeemer] Confirmed in block ${txReceipt.blockNumber}`,
          );
          confirmed = true;
          break;
        }
      }

      if (!confirmed) {
        console.warn(
          `[OnChainRedeemer] TX not confirmed after 60s, but may still succeed`,
        );
      }

      // Calculate USDC redeemed
      const balanceAfter = await this.usdc!.balanceOf(this.wallet!.address);
      const redeemed =
        (parseFloat(balanceAfter.toString()) -
          parseFloat(balanceBefore.toString())) /
        1e6;

      result.success = true;
      result.usdcRedeemed = redeemed;
      console.log(`[OnChainRedeemer] ✅ Redeemed $${redeemed.toFixed(2)} USDC`);
    } catch (error: any) {
      result.error = error.reason || error.message || "Unknown error";
      console.error(`[OnChainRedeemer] ❌ Redemption failed:`, result.error);

      // Provide helpful hints
      if (result.error?.includes("execution reverted")) {
        console.log(
          "[OnChainRedeemer] 💡 This might mean: market not resolved, no tokens to redeem, or already redeemed",
        );
      }
    }

    return result;
  }

  /**
   * Redeem all winning positions for a wallet
   */
  async redeemAllWinningPositions(walletAddress?: string): Promise<{
    totalChecked: number;
    totalRedeemed: number;
    totalUsdcRedeemed: number;
    results: RedemptionResult[];
  }> {
    console.log(
      "[OnChainRedeemer] Starting redemption of all winning positions...",
    );

    const redeemable = await this.getRedeemablePositions(walletAddress);

    if (redeemable.length === 0) {
      console.log("[OnChainRedeemer] No redeemable positions found");
      return {
        totalChecked: 0,
        totalRedeemed: 0,
        totalUsdcRedeemed: 0,
        results: [],
      };
    }

    // Calculate expected value
    const expectedValue = redeemable.reduce(
      (sum, p) => sum + p.size * p.curPrice,
      0,
    );
    console.log(
      `[OnChainRedeemer] Found ${redeemable.length} positions worth ~$${expectedValue.toFixed(2)}`,
    );

    const results: RedemptionResult[] = [];
    let totalRedeemed = 0;
    let totalUsdcRedeemed = 0;

    for (const position of redeemable) {
      const result = await this.redeemPosition(position);
      results.push(result);

      if (result.success) {
        totalRedeemed++;
        totalUsdcRedeemed += result.usdcRedeemed || 0;
      }

      // Delay between transactions
      await new Promise((r) => setTimeout(r, 3000));
    }

    console.log(
      `[OnChainRedeemer] Redemption complete: ${totalRedeemed}/${redeemable.length} positions, $${totalUsdcRedeemed.toFixed(2)} USDC`,
    );

    return {
      totalChecked: redeemable.length,
      totalRedeemed,
      totalUsdcRedeemed,
      results,
    };
  }

  /**
   * Get current USDC balance
   */
  async getUsdcBalance(walletAddress?: string): Promise<number> {
    if (!(await this.init())) return 0;

    const address = walletAddress || this.wallet!.address;
    const balance = await this.usdc!.balanceOf(address);
    return parseFloat(balance.toString()) / 1e6;
  }
}

// Singleton instance
let onChainRedeemerInstance: OnChainRedeemerService | null = null;

export function getOnChainRedeemerService(): OnChainRedeemerService {
  if (!onChainRedeemerInstance) {
    onChainRedeemerInstance = new OnChainRedeemerService();
  }
  return onChainRedeemerInstance;
}
