import { config } from "../config.js";

export type RhiveXRecheckBand = "base" | "hours_48" | "hours_24" | "instant";

export type RhiveXRecheckThresholds = {
  enabled: boolean;
  usdTier48h: number;
  usdTier24h: number;
  usdInstant: number;
  maxChecksPerUtcDay: number;
};

export function rhiveXRecheckThresholds(): RhiveXRecheckThresholds {
  return {
    enabled: config.rhiveTiersEnabled,
    usdTier48h: config.RHIVE_X_RECHECK_USD_TIER1,
    usdTier24h: config.RHIVE_X_RECHECK_USD_TIER2,
    usdInstant: config.RHIVE_X_RECHECK_USD_TIER3,
    maxChecksPerUtcDay: config.RHIVE_X_RECHECK_MAX_PER_DAY,
  };
}

const HOUR_MS = 60 * 60 * 1000;

export function bandCooldownMs(band: RhiveXRecheckBand): number {
  switch (band) {
    case "instant":
      return 0;
    case "hours_24":
      return 24 * HOUR_MS;
    case "hours_48":
      return 48 * HOUR_MS;
    default:
      return 0;
  }
}

/** Current $RHIVE USD on the profile wallet → recheck band (holdings do not auto-pass eligibility). */
export function rhiveUsdToRecheckBand(usdValue: number, thresholds: RhiveXRecheckThresholds): RhiveXRecheckBand {
  if (!thresholds.enabled) return "base";
  if (!Number.isFinite(usdValue) || usdValue <= 0) return "base";
  if (usdValue >= thresholds.usdInstant) return "instant";
  if (usdValue >= thresholds.usdTier24h) return "hours_24";
  if (usdValue >= thresholds.usdTier48h) return "hours_48";
  return "base";
}