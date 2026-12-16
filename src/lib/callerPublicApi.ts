import { config } from "../config.js";
import { resolveCallerAvatarUrl } from "./callerAvatar.js";
import { isUntrackedTrackingStatus } from "./callerUntracked.js";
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
  // Hide only junk placeholder rows ($1 ingest). Sub-$5k calls stay visible with priceUnavailable when untracked.
  const entryMc = Number(row.entry_mc);
  if (entryMc > 0 && entryMc <= 2) return false;
  return true;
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
  const priceUnavailable = isUntrackedTrackingStatus(row.tracking_status as string);
  const entryMc = priceUnavailable ? null : storedEntryMc;
  const peakMc = priceUnavailable ? null : storedPeakMc;
  const currentMc = priceUnavailable ? null : storedCurrentMc;
  const peakMultiple =
    priceUnavailable || !(storedEntryMc > 0) ? null : storedPeakMc / storedEntryMc;
  const tokenCa = row.token_ca as string;
  const pairAddress = (row.pair_address as string | null) ?? null;
  const mint = config.RHIVE_MINT_ADDRESS;
  const winEligibleSinceRaw = row.win_eligible_since as string | null | undefined;
  const winEligibleSince = winEligibleSinceRaw ? new Date(winEligibleSinceRaw).toISOString() : null;
  const sustainMin = config.CALLER_WIN_SUSTAIN_MINUTES;
  const winMult = config.CALLER_WIN_PEAK_MULTIPLE;
  const peakMeetsWin =
    !priceUnavailable && storedEntryMc > 0 && storedPeakMc >= storedEntryMc * winMult;
  const sustainedForWin =
    row.is_win === true ||
    (peakMeetsWin &&
      winEligibleSince !== null &&
      Date.now() - new Date(winEligibleSince).getTime() >= sustainMin * 60_000);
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
    isWin: row.is_win === true,
    winEligibleSince: locked ? null : winEligibleSince,
    winAudit: locked
      ? null
      : {
          requiredPeakMultiple: winMult,
          sustainMinutes: sustainMin,
          peakMultiple: peakMultiple === null ? 0 : Number(peakMultiple.toFixed(2)),
          peakMeetsThreshold: peakMeetsWin,
          sustainedForWin,
          chartSustainUsed: peakMeetsWin && sustainedForWin,
          mcSeriesPublic: false,
          note: "Win requires a Birdeye mcap candle close ≥ 2× entry (sustain window). Stored winEligibleSince comes from that candle when available.",
        },
    isRug: row.is_rug === true,
    isHighRisk: row.is_high_risk === true,
    qualityPassed: row.quality_passed === true && !priceUnavailable,
    moderationStatus: row.moderation_status as string,
    trackingStatus: row.tracking_status as string,
    feedLocked: locked,
    dexscreenerUrl: locked ? null : dexscreenerChartUrl(tokenCa, pairAddress),
    priceTracking: locked
      ? null
      : {
          poolAddress: pairAddress,
          poolSide: priceUnavailable ? null : ("token" as const),
          selectionRule: "birdeye_token_mcap" as const,
          note: priceUnavailable
            ? "No qualified AMM pool for this mint right now — call is listed without entry/peak MC."
            : CALLER_PRICE_TRACKING_NOTE,
          verified: !priceUnavailable,
        },
    jupiterSwapUrl: locked ? null : jupiterSwapUrl(tokenCa),
    rhiveJupiterUrl: jupiterSwapUrl(mint ?? null),
  };
}