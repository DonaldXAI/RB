import { EA_APPROVAL_RATE_MIN_SAMPLE } from "./constants.js";

function followerBucket(followers: number | null | undefined): string | null {
  const n = Number(followers ?? 0);
  if (n < 500) return null;
  if (n < 2000) return "500-2K";
  if (n < 10000) return "2K-10K";
  return "10K+";
}

export function mapPublicTesterCard(input: {
  tester_number: number;
  niches: string[];
  devices: string[];
  is_available: boolean;
  reports_submitted: number;
  reports_approved: number;
  missions_completed: number;
  rating_sum: number;
  rating_count: number;
  x_followers?: number | null;
  wallet_first_tx_at?: string | null;
}) {
  const submitted = Number(input.reports_submitted ?? 0);
  const approved = Number(input.reports_approved ?? 0);
  const approvalRatePct =
    submitted >= EA_APPROVAL_RATE_MIN_SAMPLE ? Math.round((approved / submitted) * 1000) / 10 : null;
  const avgRating =
    input.rating_count > 0 ? Math.round((input.rating_sum / input.rating_count) * 10) / 10 : null;

  let walletAgeMonths: number | null = null;
  if (input.wallet_first_tx_at) {
    const months = (Date.now() - Date.parse(input.wallet_first_tx_at)) / (30 * 24 * 60 * 60 * 1000);
    walletAgeMonths = Math.max(1, Math.floor(months));
  }

  return {
    alias: `Tester #${String(input.tester_number).padStart(3, "0")}`,
    niches: input.niches ?? [],
    devices: input.devices ?? [],
    isAvailable: input.is_available === true,
    missionsCompleted: Number(input.missions_completed ?? 0),
    approvalRatePct,
    avgRating,
    followerBucket: followerBucket(input.x_followers),
    walletAgeMonths,
    badges: {
      reliableTester:
        input.missions_completed >= 10 && approvalRatePct !== null && approvalRatePct >= 85 ? true : undefined,
    },
  };
}