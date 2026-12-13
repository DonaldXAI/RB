import { MAINNET_USDC_MINT, USDC_DECIMALS } from "../config.js";

export type ManualUsdcPaymentLeg = {
  id: "escrow" | "revenue";
  label: string;
  walletAddress: string;
  amountUsdc: number;
  /** Use this string in QR codes (plain base58). Most wallets accept this as a receive address. */
  qrText: string;
  /**
   * Solana Pay–style URI. Many mobile wallets reject spl-token query params ("invalid address").
   * Do not put this in a QR unless you know the wallet supports it.
   */
  solanaPayUri: string;
};

export type ManualUsdcPayment = {
  tokenMint: string;
  tokenSymbol: "USDC";
  tokenDecimals: typeof USDC_DECIMALS;
  /** Preferred QR payload — never the solana: prefix alone in an "address" input */
  qrEncoding: "wallet_address_only";
  legs: ManualUsdcPaymentLeg[];
  singleTransaction: {
    enabled: boolean;
    headline: string;
    steps: string[];
  };
};

function formatUsdcAmount(amountUsdc: number): string {
  const fixed = amountUsdc.toFixed(USDC_DECIMALS);
  return fixed.replace(/\.?0+$/, "");
}

export function buildSolanaPayUsdcUri(recipient: string, amountUsdc: number): string {
  const params = new URLSearchParams();
  params.set("amount", formatUsdcAmount(amountUsdc));
  params.set("spl-token", MAINNET_USDC_MINT);
  params.set("label", "RaidHive");
  return `solana:${recipient}?${params.toString()}`;
}

export function buildManualUsdcPayment(input: {
  escrowWallet: string;
  revenueWallet: string;
  escrowUsdc: number;
  revenueUsdc: number;
}): ManualUsdcPayment {
  const legs: ManualUsdcPaymentLeg[] = [
    {
      id: "escrow",
      label: "Bounty pool (escrow)",
      walletAddress: input.escrowWallet,
      amountUsdc: input.escrowUsdc,
      qrText: input.escrowWallet,
      solanaPayUri: buildSolanaPayUsdcUri(input.escrowWallet, input.escrowUsdc),
    },
  ];

  if (input.revenueUsdc > 0) {
    legs.push({
      id: "revenue",
      label: "Platform + boost fees (revenue)",
      walletAddress: input.revenueWallet,
      amountUsdc: input.revenueUsdc,
      qrText: input.revenueWallet,
      solanaPayUri: buildSolanaPayUsdcUri(input.revenueWallet, input.revenueUsdc),
    });
  }

  const total = input.escrowUsdc + input.revenueUsdc;
  const steps =
    input.revenueUsdc > 0
      ? [
          `From your linked founder wallet, send USDC (SPL, mint ${MAINNET_USDC_MINT.slice(0, 8)}…) on Solana mainnet.`,
          `One transaction (default): add two USDC transfers — ${formatUsdcAmount(input.escrowUsdc)} USDC → escrow, ${formatUsdcAmount(input.revenueUsdc)} USDC → revenue (${formatUsdcAmount(total)} USDC total).`,
          "Verify with one signature: POST verify-deposit with deposit_tx_hash only (omit revenue_tx_hash).",
          "Or pay in two transactions and verify with deposit_tx_hash + revenue_tx_hash.",
          "QR codes should encode the plain wallet address (qrText), not the solana: link, unless your wallet explicitly supports Solana Pay SPL URIs.",
        ]
      : [
          `Send ${formatUsdcAmount(input.escrowUsdc)} USDC to the escrow wallet from your linked founder wallet.`,
          "Verify with deposit_tx_hash after the transaction confirms.",
        ];

  return {
    tokenMint: MAINNET_USDC_MINT,
    tokenSymbol: "USDC",
    tokenDecimals: USDC_DECIMALS,
    qrEncoding: "wallet_address_only",
    legs,
    singleTransaction: {
      enabled: input.revenueUsdc > 0,
      headline:
        input.revenueUsdc > 0
          ? `One on-chain transaction, ${formatUsdcAmount(total)} USDC total (escrow + fees)`
          : `Send ${formatUsdcAmount(input.escrowUsdc)} USDC to escrow`,
      steps,
    },
  };
}