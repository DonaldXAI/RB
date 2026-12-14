import { ELIGIBILITY_X_COOLDOWN_MS, X_TIER_REFRESH_MS } from "./eligibilityTiming.js";
import {
  bandCooldownMs,
  rhiveUsdToRecheckBand,
  rhiveXRecheckThresholds,
  type RhiveXRecheckBand,
} from "./eligibilityXRecheckConfig.js";

export { ELIGIBILITY_X_COOLDOWN_DAYS, ELIGIBILITY_X_COOLDOWN_MS, X_TIER_REFRESH_DAYS, X_TIER_REFRESH_MS } from "./eligibilityTiming.js";

export type EligibilityChecklistItem = {
  id: "account_age" | "reach" | "activity" | "wallet";
  passed: boolean;
  message: string;
  current?: number;
  required?: number;
};

export type EligibilityXRecheckPublic = {
  rhiveRecheckEnabled: boolean;
  /** USD value used for band (current balance at last check / status read). */
  rhiveUsdValue: number | null;
  rhiveBalanceCheckedAt: string | null;
  recheckBand: RhiveXRecheckBand | "base";
  effectiveCooldownHours: number;
  xChecksUsedToday: number;
  xChecksRemainingToday: number | null;
  xChecksDailyLimit: number | null;
  /** Holding $RHIVE only shortens wait between X checks — never auto-pass. */
  rhiveRecheckDisclaimer: string;
};

export function parseNotesIsoMs(notes: Record<string, unknown> | null | undefined, key: string): number | null {
  const raw = notes?.[key];
  if (typeof raw !== "string") return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Last full X eligibility run (user + timeline). */
export function eligibilityXLastCheckMs(notes: Record<string, unknown> | null | undefined): number | null {
  return parseNotesIsoMs(notes, "eligibilityXLastCheckAt") ?? parseNotesIsoMs(notes, "eligibilityLastCheckAt");
}

export function utcDateKey(ms = Date.now()): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function readEligibilityXDailyCount(notes: Record<string, unknown> | null | undefined, nowMs = Date.now()): number {
  const block = notes?.eligibilityXDaily;
  if (!block || typeof block !== "object") return 0;
  const row = block as { date?: unknown; count?: unknown };
  if (row.date !== utcDateKey(nowMs)) return 0;
  const count = Number(row.count ?? 0);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

export function bumpEligibilityXDailyCount(
  notes: Record<string, unknown>,
  nowMs = Date.now(),
): Record<string, unknown> {
  const date = utcDateKey(nowMs);
  const used = readEligibilityXDailyCount(notes, nowMs);
  return {
    ...notes,
    eligibilityXDaily: { date, count: used + 1 },
  };
}

function effectiveCooldownMs(band: RhiveXRecheckBand | "base", rhiveBenefitActive: boolean): number {
  if (!rhiveBenefitActive || band === "base") return ELIGIBILITY_X_COOLDOWN_MS;
  return bandCooldownMs(band);
}

export type EligibilityXRecheckInput = {
  /** Live $RHIVE USD on the user's own linked wallet (0 if no wallet / tiers off / no price). */
  rhiveUsdValue: number;
  walletLinkedForRhive: boolean;
};

function resolveBand(input: EligibilityXRecheckInput): RhiveXRecheckBand | "base" {
  const thresholds = rhiveXRecheckThresholds();
  if (!input.walletLinkedForRhive) return "base";
  return rhiveUsdToRecheckBand(input.rhiveUsdValue, thresholds);
}

export function buildEligibilityXRecheckPublic(
  input: EligibilityXRecheckInput,
  notes: Record<string, unknown> | null | undefined,
  checkedAt: string | null,
  nowMs = Date.now(),
): EligibilityXRecheckPublic {
  const thresholds = rhiveXRecheckThresholds();
  const walletLinked = input.walletLinkedForRhive;
  const band = resolveBand(input);
  const rhiveBenefitActive = band !== "base";
  const cooldownMs = effectiveCooldownMs(band, rhiveBenefitActive);
  const usedToday = readEligibilityXDailyCount(notes, nowMs);
  const dailyLimit =
    rhiveBenefitActive && band === "instant" ? thresholds.maxChecksPerUtcDay : null;
  const remaining =
    dailyLimit !== null ? Math.max(0, dailyLimit - usedToday) : null;

  return {
    rhiveRecheckEnabled: thresholds.enabled,
    rhiveUsdValue: walletLinked && thresholds.enabled ? input.rhiveUsdValue : null,
    rhiveBalanceCheckedAt: checkedAt,
    recheckBand: band,
    effectiveCooldownHours: cooldownMs / (60 * 60 * 1000),
    xChecksUsedToday: usedToday,
    xChecksRemainingToday: remaining,
    xChecksDailyLimit: dailyLimit,
    rhiveRecheckDisclaimer:
      "Holding $RHIVE only reduces wait time between X eligibility checks. You must still pass every requirement.",
  };
}

export function evaluateEligibilityXRun(
  notes: Record<string, unknown> | null | undefined,
  input: EligibilityXRecheckInput,
  checkedAt: string | null,
  nowMs = Date.now(),
): EligibilityXRecheckPublic & { nextXCheckAt: string | null; canRunXEligibilityCheck: boolean; blockReason?: string } {
  const thresholds = rhiveXRecheckThresholds();
  const recheck = buildEligibilityXRecheckPublic(input, notes, checkedAt, nowMs);
  const last = eligibilityXLastCheckMs(notes);
  if (last === null) {
    return { ...recheck, nextXCheckAt: null, canRunXEligibilityCheck: true };
  }

  const band = resolveBand(input);
  const rhiveBenefitActive = band !== "base";
  const cooldownMs = effectiveCooldownMs(band, rhiveBenefitActive);

  if (rhiveBenefitActive && band === "instant") {
    const used = readEligibilityXDailyCount(notes, nowMs);
    if (used >= thresholds.maxChecksPerUtcDay) {
      const resetAt = new Date(Date.parse(`${utcDateKey(nowMs)}T00:00:00.000Z`) + 24 * 60 * 60 * 1000).toISOString();
      return {
        ...recheck,
        nextXCheckAt: resetAt,
        canRunXEligibilityCheck: false,
        blockReason: `You have used all ${thresholds.maxChecksPerUtcDay} X eligibility checks for today (UTC). Try again after ${resetAt}.`,
      };
    }
  }

  const elapsed = nowMs - last;
  if (elapsed < cooldownMs) {
    const nextAt = new Date(last + cooldownMs).toISOString();
    return {
      ...recheck,
      nextXCheckAt: nextAt,
      canRunXEligibilityCheck: false,
      blockReason: `You can run the next X eligibility check after ${nextAt}`,
    };
  }

  return { ...recheck, nextXCheckAt: null, canRunXEligibilityCheck: true };
}

export function nextEligibilityXCheckAt(
  notes: Record<string, unknown> | null | undefined,
  input: EligibilityXRecheckInput = { rhiveUsdValue: 0, walletLinkedForRhive: false },
  checkedAt: string | null = null,
  nowMs = Date.now(),
): string | null {
  return evaluateEligibilityXRun(notes, input, checkedAt, nowMs).nextXCheckAt;
}

export function canRunEligibilityXNow(
  notes: Record<string, unknown> | null | undefined,
  input: EligibilityXRecheckInput = { rhiveUsdValue: 0, walletLinkedForRhive: false },
  checkedAt: string | null = null,
  nowMs = Date.now(),
): boolean {
  return evaluateEligibilityXRun(notes, input, checkedAt, nowMs).canRunXEligibilityCheck;
}

export function xTierRefreshLastMs(notes: Record<string, unknown> | null | undefined): number | null {
  return (
    parseNotesIsoMs(notes, "xTierRefreshedAt") ??
    parseNotesIsoMs(notes, "eligibilityXLastCheckAt") ??
    parseNotesIsoMs(notes, "eligibilityLastCheckAt")
  );
}

export function nextXTierRefreshAt(notes: Record<string, unknown> | null | undefined): string | null {
  const last = xTierRefreshLastMs(notes);
  if (last === null) return null;
  return new Date(last + X_TIER_REFRESH_MS).toISOString();
}

export function isAwaitingWalletOnly(notes: Record<string, unknown> | null | undefined): boolean {
  if (notes?.eligibilityStatus === "pending_wallet") return true;
  return typeof notes?.xEligibilityPassedAt === "string";
}

export function mergeWalletChecklistPassed(
  checklist: EligibilityChecklistItem[] | undefined,
): EligibilityChecklistItem[] {
  const base = Array.isArray(checklist) ? checklist.map((item) => ({ ...item })) : [];
  const wallet = base.find((item) => item.id === "wallet");
  if (wallet) {
    wallet.passed = true;
    wallet.message = "A valid Solana payout wallet is on your profile.";
  } else {
    base.push({
      id: "wallet",
      passed: true,
      message: "A valid Solana payout wallet is on your profile.",
    });
  }
  return base;
}