import {
  asUsdc,
  assertWalletAddress,
  config,
  MAINNET_USDC_MINT,
  recalculateCampaignDepositFees,
  supabase,
  throwDb,
} from "../config.js";
import type { RhiveTier } from "./rhiveTier.js";
import { buildManualUsdcPayment, type ManualUsdcPayment } from "./solanaManualUsdcPayment.js";
import { verifyUsdcCredit } from "../services/helius.js";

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
  verify: {
    defaultMode: "single_signature" | "split_signatures";
    modes: Array<{
      id: "single_signature" | "split_signatures";
      label: string;
      depositTxHash: "required";
      revenueTxHash: "omit" | "required";
    }>;
  };
  /** Manual send / QR — use legs[].qrText in QR, not solanaPayUri (wallet compatibility). */
  manualPayment: ManualUsdcPayment | null;
};

type CampaignDepositRow = {
  id: string;
  status: string;
  total_budget_usdc: unknown;
  boost_fee_usdc?: unknown;
  bundle_boost_fee_usdc?: unknown;
};

export async function loadFounderLinkedWallet(founderId: string): Promise<string | null> {
  const { data, error } = await supabase.from("profiles").select("wallet_address").eq("id", founderId).maybeSingle();
  if (error) throwDb(error, "load founder wallet");
  const raw = data?.wallet_address;
  if (typeof raw !== "string" || !raw.trim()) return null;
  return assertWalletAddress(raw);
}

export function buildCampaignDepositInstructions(
  campaign: CampaignDepositRow,
  founderTier: RhiveTier,
  options?: { founderWalletAddress?: string | null },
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
    verify: {
      defaultMode: "single_signature" as const,
      modes: [
        {
          id: "single_signature" as const,
          label: "One transaction signature (escrow only or escrow + revenue in one tx)",
          depositTxHash: "required" as const,
          revenueTxHash: "omit" as const,
        },
      ],
    },
    manualPayment: null as ManualUsdcPayment | null,
  };

  function withManualPayment(
    deposit: CampaignDepositAmounts | null,
  ): Pick<CampaignDepositInstructions, "manualPayment"> {
    if (!deposit) return { manualPayment: null };
    return {
      manualPayment: buildManualUsdcPayment({
        escrowWallet: config.ESCROW_WALLET_ADDRESS,
        revenueWallet: config.REVENUE_WALLET_ADDRESS,
        escrowUsdc: deposit.escrowUsdc,
        revenueUsdc: deposit.revenueUsdc,
      }),
    };
  }

  if (status === "pending_admin_review") {
    return {
      ...base,
      canDeposit: false,
      message:
        "RaidHive is reviewing this bounty pool. You can deposit after it is approved.",
      deposit: null,
      ...withManualPayment(null),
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
      ...withManualPayment(null),
    };
  }

  const fees = recalculateCampaignDepositFees(campaign, founderTier);
  const revenueUsdc = asUsdc(fees.revenueUsdc);
  const founderWalletAddress = options?.founderWalletAddress?.trim() ?? "";
  const depositAmounts: CampaignDepositAmounts = {
    escrowUsdc: asUsdc(fees.escrowUsdc),
    revenueUsdc,
    platformFeeUsdc: asUsdc(fees.platformFeeUsdc),
    boostFeeUsdc: asUsdc(fees.boostFeeUsdc),
  };
  const manual = withManualPayment(depositAmounts);

  if (!founderWalletAddress) {
    return {
      ...base,
      canDeposit: false,
      message:
        "Link your Solana payout wallet on Creator Dashboard before sending USDC or verifying a deposit.",
      deposit: depositAmounts,
      payment: {
        singleTransaction: true,
        splitTransactions: revenueUsdc > 0,
      },
      verify: base.verify,
      ...manual,
    };
  }

  return {
    ...base,
    canDeposit: true,
    message: null,
    deposit: depositAmounts,
    payment: {
      singleTransaction: true,
      splitTransactions: revenueUsdc > 0,
    },
    verify: {
      defaultMode: "single_signature",
      modes: [
        {
          id: "single_signature",
          label: "One signature — submit only deposit_tx_hash (tx must include escrow and revenue USDC)",
          depositTxHash: "required",
          revenueTxHash: "omit",
        },
        ...(revenueUsdc > 0
          ? [
              {
                id: "split_signatures" as const,
                label: "Two signatures — deposit_tx_hash for escrow, revenue_tx_hash for fees",
                depositTxHash: "required" as const,
                revenueTxHash: "required" as const,
              },
            ]
          : []),
      ],
    },
    ...manual,
  };
}

export async function inspectDepositTransaction(
  campaign: CampaignDepositRow,
  founderTier: RhiveTier,
  signature: string,
): Promise<DepositTxCheckResult> {
  const fees = recalculateCampaignDepositFees(campaign, founderTier);
  const escrowUsdc = asUsdc(fees.escrowUsdc);
  const revenueUsdc = asUsdc(fees.revenueUsdc);

  const escrowLeg = await verifyUsdcCredit(signature, config.ESCROW_WALLET_ADDRESS, escrowUsdc, true);
  if (!escrowLeg.verified && escrowLeg.error === "Transaction not found") {
    return {
      signature,
      finalized: false,
      coversEscrow: false,
      coversRevenue: false,
      verifyMode: "incomplete",
      suggestedVerify: {
        campaignId: campaign.id,
        deposit_tx_hash: signature,
        revenue_tx_hash: null,
      },
      message: "Transaction not finalized on-chain yet — wait a few seconds and check again.",
    };
  }

  const revenueSameTx =
    revenueUsdc > 0
      ? await verifyUsdcCredit(signature, config.REVENUE_WALLET_ADDRESS, revenueUsdc, true)
      : { verified: true };

  const coversEscrow = escrowLeg.verified;
  const coversRevenue = revenueUsdc <= 0 || revenueSameTx.verified;

  let verifyMode: DepositTxCheckResult["verifyMode"] = "incomplete";
  let revenue_tx_hash: string | null = null;
  let message: string | null = null;

  if (coversEscrow && coversRevenue) {
    verifyMode = "single_signature";
    message = "Use verify with only deposit_tx_hash (one signature).";
  } else if (coversEscrow && revenueUsdc > 0 && !coversRevenue) {
    verifyMode = "split_signatures";
    revenue_tx_hash = null;
    message =
      "Escrow is funded in this tx. Send a second tx for platform fees to the revenue wallet, then verify with deposit_tx_hash and revenue_tx_hash.";
  } else if (!coversEscrow) {
    message = escrowLeg.error ?? "This transaction does not fund escrow with the expected USDC amount.";
  }

  return {
    signature,
    finalized: true,
    coversEscrow,
    coversRevenue,
    verifyMode,
    suggestedVerify: {
      campaignId: campaign.id,
      deposit_tx_hash: signature,
      revenue_tx_hash,
    },
    message,
  };
}

export type DepositTxCheckResult = {
  signature: string;
  finalized: boolean;
  coversEscrow: boolean;
  coversRevenue: boolean;
  verifyMode: "single_signature" | "split_signatures" | "incomplete";
  suggestedVerify: {
    campaignId: string;
    deposit_tx_hash: string;
    revenue_tx_hash: string | null;
  };
  message: string | null;
};