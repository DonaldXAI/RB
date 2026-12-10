import { asUsdc, config, MAINNET_USDC_MINT, recalculateCampaignDepositFees } from "../config.js";
import type { RhiveTier } from "./rhiveTier.js";

export type CampaignDepositAmounts = {
  escrowUsdc: number;
  revenueUsdc: number;
  platformFeeUsdc: number;
  boostFeeUsdc: number;
};

export type CampaignDepositInstructions = {
  campaignId: string;
  status: string;
  canDeposit: boolean;
  message: string | null;
  founderRhiveTier: RhiveTier;
  escrowWallet: string;
  revenueWallet: string;
  usdcMint: string;
  deposit: CampaignDepositAmounts | null;
  payment: {
    /** One Solana tx can fund escrow + revenue (two USDC transfers). */
    singleTransaction: boolean;
    /** Optional second tx hash via revenue_tx_hash on verify. */
    splitTransactions: boolean;
  };
};

type CampaignDepositRow = {
  id: string;
  status: string;
  total_budget_usdc: unknown;
  boost_fee_usdc?: unknown;
  bundle_boost_fee_usdc?: unknown;
};

export function buildCampaignDepositInstructions(
  campaign: CampaignDepositRow,
  founderTier: RhiveTier,
): CampaignDepositInstructions {
  const status = String(campaign.status ?? "");
  const base = {
    campaignId: campaign.id,
    status,
    founderRhiveTier: founderTier,
    escrowWallet: config.ESCROW_WALLET_ADDRESS,
    revenueWallet: config.REVENUE_WALLET_ADDRESS,
    usdcMint: MAINNET_USDC_MINT,
    payment: { singleTransaction: true, splitTransactions: false },
  };

  if (status === "pending_admin_review") {
    return {
      ...base,
      canDeposit: false,
      message:
        "RaidHive is reviewing this bounty pool. You can deposit after it is approved.",
      deposit: null,
    };
  }

  if (status !== "awaiting_deposit") {
    return {
      ...base,
      canDeposit: false,
      message:
        status === "active"
          ? "This pool is already funded."
          : "This pool is not awaiting a deposit.",
      deposit: null,
    };
  }

  const fees = recalculateCampaignDepositFees(campaign, founderTier);
  const revenueUsdc = asUsdc(fees.revenueUsdc);
  return {
    ...base,
    canDeposit: true,
    message: null,
    deposit: {
      escrowUsdc: asUsdc(fees.escrowUsdc),
      revenueUsdc,
      platformFeeUsdc: asUsdc(fees.platformFeeUsdc),
      boostFeeUsdc: asUsdc(fees.boostFeeUsdc),
    },
    payment: {
      singleTransaction: true,
      splitTransactions: revenueUsdc > 0,
    },
  };
}