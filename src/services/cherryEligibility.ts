import type { SupabaseClient } from "@supabase/supabase-js";
import { throwDb } from "../config.js";
import { walletValid } from "./eligibilityWalletComplete.js";

/**
 * Cherry mini-app eligibility — used ONLY by Cherry accounts (profiles.cherry_id set).
 *
 * Rule confirmed by the owner: Cherry account age >= 90 days AND a valid Solana
 * payout wallet on the profile. No Cherry level or follower minimums.
 *
 * The Cherry account creation date comes from Cherry's own API
 * (GET https://chat.cherry.fun/api/miniapp/me), read by this backend with the
 * verified launch token during POST /api/auth/cherry, and stored in
 * public.cherry_eligibility. A profile posted by the browser is never used.
 *
 * The result is stored in public.cherry_eligibility. Since the owner's request of
 * 2026-12-18, a stored check also writes the SAME RaidHive Verified state the main
 * site uses (profiles.verification_status / is_crypto_verified), but only on
 * profiles that belong to a Cherry account (cherry_id set):
 *   passed -> verification_status 'verified', is_crypto_verified true
 *   failed -> verification_status 'rejected', is_crypto_verified false
 * (same as a failed X re-check on the main site, which does not keep a stale
 * verified state). X-only profiles are never written here.
 */

export const CHERRY_MIN_ACCOUNT_AGE_DAYS = 90;
export const CHERRY_PROFILE_ME_URL = "https://chat.cherry.fun/api/miniapp/me";
const DAY_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 5000;

export type CherryEligibilityChecklistItem = {
  id: "cherry_account_age" | "wallet";
  passed: boolean;
  current?: number | null;
  required?: number;
  message: string;
};

export type CherryEligibilityResult = {
  ok: true;
  kind: "cherry";
  passed: boolean;
  checkedAt: string | null;
  cherryAccountCreatedAt: string | null;
  accountAgeDays: number | null;
  minAccountAgeDays: number;
  walletSaved: boolean;
  checklist: CherryEligibilityChecklistItem[];
};

type CherryEligibilityRow = {
  profile_id: string;
  cherry_account_created_at: string | null;
  cherry_profile_fetched_at: string | null;
  passed: boolean | null;
  checked_at: string | null;
  checklist: unknown;
};

/** Full days since the Cherry account was created (same floor as the X age check). Null when unknown. */
export function cherryAccountAgeDays(createdAt: string | null | undefined, now: Date = new Date()): number | null {
  if (!createdAt) return null;
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return null;
  const ageMs = now.getTime() - created;
  if (ageMs < 0) return 0;
  return Math.floor(ageMs / DAY_MS);
}

export function evaluateCherryEligibility(input: {
  createdAt: string | null | undefined;
  walletAddress: string | null | undefined;
  checkedAt?: string | null;
  now?: Date;
}): CherryEligibilityResult {
  const now = input.now ?? new Date();
  const ageDays = cherryAccountAgeDays(input.createdAt, now);
  const ageOk = ageDays !== null && ageDays >= CHERRY_MIN_ACCOUNT_AGE_DAYS;
  const walletOk = walletValid(input.walletAddress);

  const ageMessage =
    ageDays === null
      ? "We couldn't read your Cherry account age yet. Close and reopen RaidHive inside Cherry, then check again."
      : ageOk
        ? "Your Cherry account is old enough."
        : `Your Cherry account needs ${CHERRY_MIN_ACCOUNT_AGE_DAYS - ageDays} more days. Re-check once it's ${CHERRY_MIN_ACCOUNT_AGE_DAYS} days old.`;

  const checklist: CherryEligibilityChecklistItem[] = [
    {
      id: "cherry_account_age",
      passed: ageOk,
      current: ageDays,
      required: CHERRY_MIN_ACCOUNT_AGE_DAYS,
      message: ageMessage,
    },
    {
      id: "wallet",
      passed: walletOk,
      message: walletOk
        ? "A valid Solana payout wallet is on your profile."
        : "No valid Solana payout wallet is on your profile yet. Cherry normally attaches it when you open RaidHive; reopen RaidHive inside Cherry, then check again.",
    },
  ];

  return {
    ok: true,
    kind: "cherry",
    passed: ageOk && walletOk,
    checkedAt: input.checkedAt ?? null,
    cherryAccountCreatedAt: ageDays === null ? null : (input.createdAt ?? null),
    accountAgeDays: ageDays,
    minAccountAgeDays: CHERRY_MIN_ACCOUNT_AGE_DAYS,
    walletSaved: walletOk,
    checklist,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Reads createdAt from Cherry's /api/miniapp/me answer (plain or { data } wrapped). */
export function createdAtFromCherryProfile(
  body: unknown,
  expectedCherryId?: string | null,
): { ok: boolean; createdAt: string | null } {
  const outer = asRecord(body);
  if (!outer) return { ok: false, createdAt: null };
  const profile = typeof outer["cherryId"] === "string" ? outer : asRecord(outer["data"]);
  if (!profile || typeof profile["cherryId"] !== "string" || !profile["cherryId"]) {
    return { ok: false, createdAt: null };
  }
  const expected = expectedCherryId?.trim();
  if (expected && profile["cherryId"] !== expected) return { ok: false, createdAt: null };
  const raw = profile["createdAt"];
  if (typeof raw !== "string" || !Number.isFinite(Date.parse(raw))) return { ok: true, createdAt: null };
  return { ok: true, createdAt: new Date(Date.parse(raw)).toISOString() };
}

/**
 * Server-side read of the person's Cherry profile with the verified launch token.
 * Never throws: a Cherry API problem must not break Cherry sign-in.
 */
export async function fetchCherryAccountCreatedAt(
  launchToken: string,
  opts: { expectedCherryId?: string | null; fetchImpl?: typeof fetch; url?: string } = {},
): Promise<{ ok: boolean; createdAt: string | null }> {
  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await doFetch(opts.url ?? CHERRY_PROFILE_ME_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${launchToken}`, Accept: "application/json" },
      redirect: "error",
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[cherry-eligibility] Cherry profile read failed: HTTP ${res.status}`);
      return { ok: false, createdAt: null };
    }
    const body: unknown = await res.json().catch(() => null);
    return createdAtFromCherryProfile(body, opts.expectedCherryId);
  } catch (error) {
    console.warn("[cherry-eligibility] Cherry profile read failed", error instanceof Error ? error.name : "error");
    return { ok: false, createdAt: null };
  } finally {
    clearTimeout(timer);
  }
}

function isMissingTable(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const msg = (error.message ?? "").toLowerCase();
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    (msg.includes("cherry_eligibility") && (msg.includes("does not exist") || msg.includes("schema cache")))
  );
}

export async function loadCherryEligibilityRow(
  supabase: SupabaseClient,
  profileId: string,
): Promise<CherryEligibilityRow | null> {
  const row = await supabase
    .from("cherry_eligibility")
    .select("profile_id, cherry_account_created_at, cherry_profile_fetched_at, passed, checked_at, checklist")
    .eq("profile_id", profileId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load cherry eligibility");
  return (row.data as CherryEligibilityRow | null) ?? null;
}

/**
 * Called at Cherry sign-in. Stores the Cherry creation date read by the backend.
 * A failed read keeps any previously stored date. Never throws and never blocks sign-in.
 */
export async function recordCherryAccountCreatedAt(
  supabase: SupabaseClient,
  profileId: string,
  read: { ok: boolean; createdAt: string | null },
): Promise<void> {
  if (!read.ok) return;
  try {
    const saved = await supabase
      .from("cherry_eligibility")
      .upsert(
        {
          profile_id: profileId,
          cherry_account_created_at: read.createdAt,
          cherry_profile_fetched_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: "profile_id" },
      );
    if (saved.error && !isMissingTable(saved.error)) {
      console.warn(`[cherry-eligibility] store Cherry account date failed: ${saved.error.message}`);
    }
  } catch (error) {
    console.warn("[cherry-eligibility] store Cherry account date failed", error instanceof Error ? error.name : "error");
  }
}

export async function saveCherryEligibilityResult(
  supabase: SupabaseClient,
  profileId: string,
  result: CherryEligibilityResult,
): Promise<void> {
  const saved = await supabase
    .from("cherry_eligibility")
    .upsert(
      {
        profile_id: profileId,
        passed: result.passed,
        checked_at: result.checkedAt,
        checklist: result.checklist,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "profile_id" },
    );
  if (saved.error) throwDb(saved.error, "save cherry eligibility");
}

export type CherryProfileVerification = {
  verification_status: string | null;
  is_crypto_verified: boolean;
  raidHiveVerified: boolean;
};

/**
 * Mirrors a stored Cherry check onto the Cherry account's RaidHive Verified state.
 * The update is scoped to `id = profileId AND cherry_id IS NOT NULL`, so an X-only
 * profile can never be changed by the Cherry check.
 */
export type CherryManualXStatus = "none" | "pending" | "approved" | "rejected";

/**
 * RaidHive Verified for a Cherry account needs BOTH the automatic Cherry checks
 * (account age >= 90 days + Solana wallet) AND an approved manual X profile review.
 *   auto failed                         -> rejected
 *   manual X rejected                   -> rejected
 *   auto passed AND manual X approved   -> verified
 *   manual X pending, or X link pasted  -> pending (shown as "verification pending")
 *   nothing done yet                    -> unchanged (unverified)
 */
export function cherryVerifiedOutcome(
  autoPassed: boolean,
  manual: { autoChecked: boolean; xStatus: CherryManualXStatus },
): "verified" | "rejected" | "pending" | null {
  if (manual.autoChecked && !autoPassed) return "rejected";
  if (manual.xStatus === "rejected") return "rejected";
  if (manual.autoChecked && autoPassed && manual.xStatus === "approved") return "verified";
  if (manual.xStatus === "pending" || manual.xStatus === "approved") return "pending";
  if (manual.autoChecked && autoPassed) return "pending";
  return null;
}

/**
 * Mirrors the Cherry check + manual X review onto the Cherry account's RaidHive Verified state.
 * The update is scoped to `id = profileId AND cherry_id IS NOT NULL`, so an X-only
 * profile can never be changed by the Cherry check.
 * Without `manual`, the account is treated as having no manual X review.
 */
export async function syncCherryRaidHiveVerified(
  supabase: SupabaseClient,
  profileId: string,
  passed: boolean,
  checkedAt: string | null,
  manual: { autoChecked: boolean; xStatus: CherryManualXStatus } = { autoChecked: true, xStatus: "none" },
): Promise<CherryProfileVerification> {
  const profile = await supabase
    .from("profiles")
    .select("cherry_id, ai_verification_notes, verification_status")
    .eq("id", profileId)
    .maybeSingle();
  if (profile.error) throwDb(profile.error, "load profile for cherry verified state");
  const row = profile.data as { cherry_id?: string | null; ai_verification_notes?: unknown; verification_status?: string | null } | null;
  if (!row || typeof row.cherry_id !== "string" || !row.cherry_id.trim()) {
    throw new Error("Cherry verification state can only be written for Cherry accounts");
  }
  const notes = asRecord(row.ai_verification_notes) ?? {};
  const at = checkedAt ?? new Date().toISOString();
  const priorCherry = asRecord(notes["cherryEligibility"]) ?? {};
  const outcome = cherryVerifiedOutcome(passed, manual);
  const verified = outcome === "verified";
  // First payout timing reads walletCompletedAt / eligibilityXLastCheckAt from the notes.
  // Keep the first time the account became RaidHive Verified so a later re-check does not restart that wait.
  const firstPassedAt =
    typeof priorCherry["firstPassedAt"] === "string" ? (priorCherry["firstPassedAt"] as string) : verified ? at : null;
  const merged: Record<string, unknown> = {
    ...notes,
    cherryEligibility: {
      ...priorCherry,
      passed,
      checkedAt: at,
      manualXStatus: manual.xStatus,
      verifiedOutcome: outcome,
      ...(firstPassedAt ? { firstPassedAt } : {}),
    },
  };
  if (verified && typeof notes["walletCompletedAt"] !== "string") merged["walletCompletedAt"] = firstPassedAt ?? at;

  const patch: Record<string, unknown> = { ai_verification_notes: merged };
  if (outcome !== null) {
    patch["verification_status"] = outcome;
    patch["is_crypto_verified"] = verified;
  } else if (row.verification_status === "verified") {
    // A Cherry account verified by the old "automatic pass only" rule loses it until X is approved.
    patch["verification_status"] = null;
    patch["is_crypto_verified"] = false;
  } else {
    patch["is_crypto_verified"] = false;
  }

  const saved = await supabase
    .from("profiles")
    .update(patch)
    .eq("id", profileId)
    .not("cherry_id", "is", null)
    .select("verification_status, is_crypto_verified")
    .maybeSingle();
  if (saved.error) throwDb(saved.error, "save cherry verified state");
  const out = saved.data as { verification_status?: string | null; is_crypto_verified?: boolean | null } | null;
  const status = out?.verification_status ?? null;
  const isVerified = out?.is_crypto_verified === true;
  return { verification_status: status, is_crypto_verified: isVerified, raidHiveVerified: isVerified && status === "verified" };
}

/** Current RaidHive Verified state of a profile (read only). */
export async function readProfileVerification(
  supabase: SupabaseClient,
  profileId: string,
): Promise<CherryProfileVerification> {
  const row = await supabase
    .from("profiles")
    .select("verification_status, is_crypto_verified")
    .eq("id", profileId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load profile verification");
  const data = row.data as { verification_status?: string | null; is_crypto_verified?: boolean | null } | null;
  const status = data?.verification_status ?? null;
  const verified = data?.is_crypto_verified === true;
  return { verification_status: status, is_crypto_verified: verified, raidHiveVerified: verified && status === "verified" };
}

/** True when this RaidHive profile belongs to a Cherry account. */
export async function profileIsCherryAccount(supabase: SupabaseClient, profileId: string): Promise<boolean> {
  const row = await supabase.from("profiles").select("cherry_id").eq("id", profileId).maybeSingle();
  if (row.error) throwDb(row.error, "load profile cherry_id");
  const cherryId = (row.data as { cherry_id?: string | null } | null)?.cherry_id;
  return typeof cherryId === "string" && cherryId.trim().length > 0;
}

/** True when a profiles.cherry_id value marks a Cherry mini app account. */
export function isCherryProfile(cherryId: unknown): boolean {
  return typeof cherryId === "string" && cherryId.trim().length > 0;
}
