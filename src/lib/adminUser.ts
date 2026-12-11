import { asUsdc } from "../config.js";

type ProfileRow = {
  id: string;
  x_username?: string | null;
  display_name?: string | null;
  wallet_address?: string | null;
  strikes?: number | string | null;
  is_banned?: boolean | null;
  x_followers?: number | string | null;
  available_usdc?: unknown;
  pending_usdc?: unknown;
  total_earned_usdc?: unknown;
  verification_status?: string | null;
  created_at?: string;
  [key: string]: unknown;
};

export const ADMIN_USER_LIST_COLUMNS =
  "id, x_username, display_name, wallet_address, strikes, is_banned, x_followers, available_usdc, pending_usdc, total_earned_usdc, verification_status, created_at";

export function mapAdminUser(row: ProfileRow) {
  return {
    profileId: row.id,
    xUsername: row.x_username ?? null,
    displayName: row.display_name ?? null,
    walletAddress: row.wallet_address ?? null,
    strikes: Number(row.strikes ?? 0),
    isBanned: row.is_banned === true,
    xFollowers: Number(row.x_followers ?? 0),
    availableUsdc: asUsdc(row.available_usdc),
    pendingUsdc: asUsdc(row.pending_usdc),
    totalEarnedUsdc: asUsdc(row.total_earned_usdc),
    verificationStatus: row.verification_status ?? null,
    createdAt: row.created_at ?? null,
  };
}