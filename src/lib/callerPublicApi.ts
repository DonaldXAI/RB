import { config } from "../config.js";
import { resolveCallerAvatarUrl } from "./callerAvatar.js";
import { MIN_TRACKED_ENTRY_MC_USD, entryLooksUnpriced } from "./callerUntracked.js";
import { CALLER_PRICE_TRACKING_NOTE, dexscreenerChartUrl } from "../services/callerPriceTracker.js";

export function includeDemoRows(): boolean {
  return config.CALLERS_SHOW_DEMO === true;
}

export function jupiterSwapUrl(mint: string | null): string | null {
  if (!mint) return null;
  return `https://jup.ag/swap/USDC-${mint}`;
}

export function mapCallerRow(row: Record<string, unknown>, stats?: Record<string, unknown> | null) {
  const handle = row.handle as string;
  const profileId = (row.profile_id as string | null) ?? null;
  const claimedAt = row.claimed_at as string | null | undefined;
  const claimed = Boolean(profileId && claimedAt);
  return {
    id: row.id as string,
    handle,
    displayName: (row.display_name as string | null) ?? handle,
    platform: row.platform as string,
    avatarUrl: resolveCallerAvatarUrl(handle, (row.avatar_url as string | null) ?? null),
    profileUrl: (row.profile_url as string | null) ?? null,
    rhiveVerified: row.is_rhive_verified === true,
    identityVerified: row.is_identity_verified === true,
    claimed,
    listingSource: claimed ? "claimed" : "tracked",
    profileLabel: claimed
      ? null
      : "Tracked from public X posts, unclaimed",
    bio: claimed ? ((row.bio as string | null) ?? null) : null,
    stats: stats
      ? (() => {
          const totalCalls = stats.total_calls as number;
          const winRate = Number(stats.win_rate);
          const avgPeak = Number(stats.avg_peak_multiple);
          const hasQualityStats = winRate > 0 || avgPeak > 0.01;
          const qualityCalls = stats.quality_calls as number | undefined;
          return {
            totalCalls,
            qualifyingCalls: typeof qualityCalls === "number" ? qualityCalls : totalCalls,
            winRate,
            avgPeakMultiple: hasQualityStats ? avgPeak : null,
            rugRate: Number(stats.rug_rate),
            highRiskRate: Number(stats.high_risk_rate ?? 0),
            alphaScore: Number(stats.alpha_score),
            rank: stats.rank as number | null,
          };
        })()
      : null,
  };
}

export function isPublicCallerCallRow(row: Record<string, unknown>): boolean {
  if (row.moderation_status !== "published") return false;
  if (row.is_demo === true) return false;
  return true;
}

const SPOT_NOTE_DEX =
  "Current MC from DexScreener (spot only). Call-time entry is not verified — call stays untracked and excluded from stats until Birdeye OHLCV backfill.";
const SPOT_NOTE_BIRDEYE =
  "Current MC from Birdeye (spot only). Call-time entry is not verified — call stays untracked and excluded from stats until Birdeye OHLCV backfill.";

/**
 * fixed9: a spot MC on an unpriced (untracked) call is shown ONLY when the reconcile recorded where it
 * came from (spot_mc_source, sql v13), it is fresh, and it is not junk. Without that provenance the stored
 * current_mc may be a stale Birdeye value ($0.77) or the seed placeholder ($1) — never label it Dex spot.
 */
function verifiedSpot(row: Record<string, unknown>, storedCurrentMc: number): {
  source: "dexscreener" | "birdeye";
  pairAddress: string | null;
} | null {
  const source = row.spot_mc_source;
  if (source !== "dexscreener" && source !== "birdeye") return null;
  const atRaw = row.spot_mc_at as string | null | undefined;
  const at = atRaw ? Date.parse(atRaw) : Number.NaN;
  if (!Number.isFinite(at)) return null;
  if (Date.now() - at > config.CALLER_SPOT_MC_MAX_AGE_MINUTES * 60_000) return null;
  if (!(storedCurrentMc >= Math.max(config.CALLER_SPOT_MC_MIN_USD, 3))) return null;
  return { source, pairAddress: (row.spot_mc_pair_address as string | null | undefined) ?? null };
}

export function mapCallRow(
  row: Record<string, unknown>,
  options: { alphaPro: boolean; feedDelayMs: number },
) {
  const calledAt = new Date(row.called_at as string);
  const ageMs = Date.now() - calledAt.getTime();
  const locked = !options.alphaPro && ageMs < options.feedDelayMs;
  const storedEntryMc = Number(row.entry_mc);
  const storedPeakMc = Number(row.peak_mc);
  const storedCurrentMc = Number(row.current_mc);
  const priceUnavailable = entryLooksUnpriced(storedEntryMc);
  const entryMc = priceUnavailable ? null : storedEntryMc;
  const peakMc = priceUnavailable ? null : storedPeakMc;
  const spot = priceUnavailable ? verifiedSpot(row, storedCurrentMc) : null;
  const spotCurrentMcOnly = spot !== null;
  const currentMc = priceUnavailable ? (spot ? storedCurrentMc : null) : storedCurrentMc;
  const peakMultiple =
    priceUnavailable || !(storedEntryMc > 0) ? null : storedPeakMc / storedEntryMc;
  const tokenCa = row.token_ca as string;
  /** Unpriced rows: only the verified spot pair (legacy pair_address values can belong to other tokens). */
  const pairAddress = priceUnavailable
    ? (spot?.pairAddress ?? null)
    : ((row.pair_address as string | null) ?? null);
  const mint = config.RHIVE_MINT_ADDRESS;
  const winEligibleSinceRaw = row.win_eligible_since as string | null | undefined;
  const winEligibleSince = winEligibleSinceRaw ? new Date(winEligibleSinceRaw).toISOString() : null;
  const sustainMin = config.CALLER_WIN_SUSTAIN_MINUTES;
  const winMult = config.CALLER_WIN_PEAK_MULTIPLE;
  const peakMeetsWin =
    !priceUnavailable && storedEntryMc > 0 && storedPeakMc >= storedEntryMc * winMult;
  const measuredForRank =
    row.quality_passed === true &&
    storedEntryMc >= MIN_TRACKED_ENTRY_MC_USD &&
    !priceUnavailable;
  const showWin =
    !priceUnavailable &&
    storedEntryMc >= MIN_TRACKED_ENTRY_MC_USD &&
    row.is_win === true;
  const showRug = !priceUnavailable && row.is_rug === true;

  return {
    id: row.id as string,
    callerId: row.caller_id as string,
    tokenCa: locked ? null : tokenCa,
    tokenSymbol: (row.token_symbol as string | null) ?? null,
    tokenName: (row.token_name as string | null) ?? null,
    postUrl: locked ? null : (row.post_url as string),
    calledAt: calledAt.toISOString(),
    entryMc: locked ? null : entryMc,
    peakMc: locked ? null : peakMc,
    currentMc: locked ? null : currentMc,
    peakMultiple:
      locked || peakMultiple === null ? null : Number(peakMultiple.toFixed(2)),
    priceUnavailable: priceUnavailable && !locked,
    spotCurrentMcOnly: spotCurrentMcOnly && !locked,
    isWin: showWin,
    winEligibleSince: locked ? null : winEligibleSince,
    winAudit: locked
      ? null
      : {
          requiredPeakMultiple: winMult,
          sustainMinutes: sustainMin,
          peakMultiple: peakMultiple === null ? 0 : Number(peakMultiple.toFixed(2)),
          peakMeetsThreshold: peakMeetsWin,
          sustainedForWin: peakMeetsWin,
          sustainAuditOnly: true,
          chartSustainUsed: peakMeetsWin,
          mcSeriesPublic: false,
          note: "Win is peak MC ≥ 2× entry (not rugged). sustainMinutes is audit-only, not a gate.",
        },
    isRug: showRug,
    isHighRisk: row.is_high_risk === true,
    qualityPassed: measuredForRank,
    moderationStatus: row.moderation_status as string,
    trackingStatus: row.tracking_status as string,
    feedLocked: locked,
    dexscreenerUrl: locked ? null : dexscreenerChartUrl(tokenCa, pairAddress),
    priceTracking: locked
      ? null
      : {
          poolAddress: pairAddress,
          poolSide: priceUnavailable && !spot ? null : ("token" as const),
          selectionRule: spot
            ? spot.source === "dexscreener"
              ? ("dexscreener_spot" as const)
              : ("birdeye_spot" as const)
            : ("birdeye_token_mcap" as const),
          note: spot
            ? spot.source === "dexscreener"
              ? SPOT_NOTE_DEX
              : SPOT_NOTE_BIRDEYE
            : priceUnavailable
              ? "Market cap is not verified yet — call is listed; Birdeye may be delayed or entry still needs backfill."
              : CALLER_PRICE_TRACKING_NOTE,
          verified: !priceUnavailable,
        },
    jupiterSwapUrl: locked ? null : jupiterSwapUrl(tokenCa),
    rhiveJupiterUrl: jupiterSwapUrl(mint ?? null),
  };
}