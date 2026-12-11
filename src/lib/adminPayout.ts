import { asUsdc } from "../config.js";

type PayoutRow = {
  id: string;
  user_id: string;
  campaign_id?: string | null;
  request_type: string;
  gross_amount_usdc?: unknown;
  net_amount_usdc?: unknown;
  gas_fee_usdc?: unknown;
  destination_wallet?: string | null;
  status: string;
  payout_tx_hash?: string | null;
  rejection_reason?: string | null;
  created_at?: string;
  processed_at?: string | null;
  [key: string]: unknown;
};

type ProfileEmbed = {
  id?: string;
  x_username?: string | null;
  display_name?: string | null;
  wallet_address?: string | null;
} | null;

type CampaignEmbed = {
  id?: string;
  project_name?: string | null;
  status?: string | null;
} | null;

export const ADMIN_PAYOUT_LIST_SELECT =
  "id, user_id, campaign_id, request_type, gross_amount_usdc, net_amount_usdc, gas_fee_usdc, destination_wallet, status, payout_tx_hash, rejection_reason, created_at, processed_at, user:profiles!user_id (id, x_username, display_name, wallet_address), campaign:campaigns (id, project_name, status)";

export function mapAdminPayout(row: PayoutRow) {
  const userRaw = row.user as ProfileEmbed | ProfileEmbed[] | undefined;
  const user = Array.isArray(userRaw) ? userRaw[0] : userRaw ?? null;
  const campRaw = row.campaign as CampaignEmbed | CampaignEmbed[] | undefined;
  const campaign = Array.isArray(campRaw) ? campRaw[0] : campRaw ?? null;

  return {
    payoutRequestId: row.id,
    userId: row.user_id,
    campaignId: row.campaign_id ?? null,
    requestType: row.request_type,
    grossAmountUsdc: asUsdc(row.gross_amount_usdc),
    netAmountUsdc: asUsdc(row.net_amount_usdc),
    gasFeeUsdc: asUsdc(row.gas_fee_usdc),
    destinationWallet: row.destination_wallet ?? null,
    status: row.status,
    payoutTxHash: row.payout_tx_hash ?? null,
    rejectionReason: row.rejection_reason ?? null,
    createdAt: row.created_at ?? null,
    processedAt: row.processed_at ?? null,
    user: user
      ? {
          profileId: user.id ?? row.user_id,
          xUsername: user.x_username ?? null,
          displayName: user.display_name ?? null,
          walletAddress: user.wallet_address ?? null,
        }
      : null,
    campaign: campaign
      ? {
          campaignId: campaign.id ?? row.campaign_id,
          projectName: campaign.project_name ?? null,
          status: campaign.status ?? null,
        }
      : null,
  };
}

export type AdminPayoutSummary = ReturnType<typeof mapAdminPayout>;

export function summarizeBatchConfirm(payouts: AdminPayoutSummary[]) {
  const totalNetUsdc = asUsdc(payouts.reduce((sum, p) => sum + p.netAmountUsdc, 0));
  const byWallet = payouts.map((p) => ({
    payoutRequestId: p.payoutRequestId,
    destinationWallet: p.destinationWallet,
    netAmountUsdc: p.netAmountUsdc,
  }));
  return { count: payouts.length, totalNetUsdc, transfers: byWallet };
}