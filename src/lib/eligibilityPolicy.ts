import { HttpError } from "../config.js";

export type EligibilityChecklistItem = {
  id: "account_age" | "reach" | "activity" | "wallet";
  passed: boolean;
  message: string;
  current?: number;
  required?: number;
};

export const ELIGIBILITY_X_COOLDOWN_DAYS = 10;
export const X_TIER_REFRESH_DAYS = 25;

const DAY_MS = 24 * 60 * 60 * 1000;

export const ELIGIBILITY_X_COOLDOWN_MS = ELIGIBILITY_X_COOLDOWN_DAYS * DAY_MS;
export const X_TIER_REFRESH_MS = X_TIER_REFRESH_DAYS * DAY_MS;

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

export function nextEligibilityXCheckAt(notes: Record<string, unknown> | null | undefined): string | null {
  const last = eligibilityXLastCheckMs(notes);
  if (last === null) return null;
  return new Date(last + ELIGIBILITY_X_COOLDOWN_MS).toISOString();
}

export function canRunEligibilityXNow(notes: Record<string, unknown> | null | undefined): boolean {
  const last = eligibilityXLastCheckMs(notes);
  if (last === null) return true;
  return Date.now() - last >= ELIGIBILITY_X_COOLDOWN_MS;
}

export function assertCanRunEligibilityX(notes: Record<string, unknown> | null | undefined): void {
  if (canRunEligibilityXNow(notes)) return;
  const nextAt = nextEligibilityXCheckAt(notes);
  throw new HttpError(
    429,
    nextAt
      ? `You can run the next X eligibility check after ${nextAt}`
      : `You can re-check X eligibility every ${ELIGIBILITY_X_COOLDOWN_DAYS} days`,
    { nextXCheckAt: nextAt },
  );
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