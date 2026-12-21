import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { HttpError, throwDb } from "../config.js";
import { MIN_LIFETIME_PUBLIC_POSTS } from "../lib/activityPolicy.js";
import { isCherryProfile, readProfileVerification } from "./cherryEligibility.js";
import { walletValid } from "./eligibilityWalletComplete.js";

/**
 * Cherry mini app: X profile link + one-time bio code ownership verification +
 * main-site X eligibility rules (owner request 2026-12-18).
 *
 * Flow:
 *  1. Cherry account (profiles.cherry_id set) pastes an X profile link and presses Confirm.
 *  2. Backend immediately generates a one-time code (e.g. RH-4K9M2X7P) to put in their X bio
 *     (or a public X post).
 *  3. Backend reads the public X profile (getUserProfile), verifies the code is present,
 *     checks numeric X user ID uniqueness (no auto-merge with another Cherry account or
 *     existing main-site X profile), and runs the exact main-site X eligibility rules
 *     (age >= 90d, followers >= 150 or 100 with badge, >= 15 posts, crypto activity & not bot-like,
 *     valid Solana payout wallet) with the main-site 10-day cooldown + $RHIVE recheck bands.
 *  4. Approved X link is locked (support/admin only) and linked to the unique numeric x_user_id.
 *     Rejected users are NOT permanently locked — they follow the exact main-site recheck rules.
 *
 * X-only profiles (no cherry_id) are never read or written here.
 */

export type CherryXStatus = "none" | "pending" | "approved" | "rejected";

export type CherryXReviewRow = {
  profile_id: string;
  x_handle: string;
  x_profile_url: string;
  x_user_id: string | null;
  bio_code: string | null;
  bio_code_issued_at: string | null;
  bio_code_expires_at: string | null;
  bio_verified_at: string | null;
  status: "pending" | "approved" | "rejected";
  submitted_at: string | null;
  reviewed_at: string | null;
  reviewed_by: string | null;
  reject_reason_code: string | null;
  reject_reason: string | null;
  x_followers: number | null;
  x_badge_type: string | null;
  updated_at: string | null;
};

export const REVIEW_COLUMNS =
  "profile_id, x_handle, x_profile_url, x_user_id, bio_code, bio_code_issued_at, bio_code_expires_at, bio_verified_at, status, submitted_at, reviewed_at, reviewed_by, reject_reason_code, reject_reason, x_followers, x_badge_type, updated_at";

const BIO_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const BIO_CODE_TTL_MS = 24 * 60 * 60 * 1000;

/** Generates a one-time code such as RH-4K9M2X7P for X bio ownership proof. */
export function generateBioCode(): string {
  const bytes = crypto.randomBytes(8);
  let body = "";
  for (let i = 0; i < 8; i++) {
    body += BIO_CODE_ALPHABET[bytes[i]! % BIO_CODE_ALPHABET.length];
  }
  return `RH-${body}`;
}

/** Case-insensitive check for the one-time code inside an X bio or public post text. */
export function bioContainsCode(text: string | null | undefined, code: string | null | undefined): boolean {
  if (!text || !code) return false;
  const needle = code.trim().toLowerCase();
  if (!needle) return false;
  return text.toLowerCase().includes(needle);
}

export function isBioCodeExpired(expiresAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!expiresAt) return true;
  const ms = Date.parse(expiresAt);
  return !Number.isFinite(ms) || ms <= nowMs;
}

/** Short list used for automatic fail codes and admin manual rejects. */
export const CHERRY_X_REJECT_REASONS = [
  { code: "account_too_new", label: "X account is younger than 90 days" },
  { code: "not_enough_followers", label: "Fewer than 150 followers (100 with a gold, blue or grey badge)" },
  { code: "not_enough_posts", label: `Fewer than ${MIN_LIFETIME_PUBLIC_POSTS} lifetime public posts` },
  { code: "not_crypto_active", label: "Not enough crypto activity on X" },
  { code: "bot_like", label: "Account looks bot-like or automated" },
  { code: "not_owner", label: "X account does not appear to belong to this user" },
  { code: "not_found", label: "X profile not found, suspended or protected" },
  { code: "other", label: "Other (see written reason)" },
] as const;
export type CherryXRejectReasonCode = (typeof CHERRY_X_REJECT_REASONS)[number]["code"];
export const CHERRY_X_REJECT_CODES = CHERRY_X_REJECT_REASONS.map((r) => r.code) as [
  CherryXRejectReasonCode,
  ...CherryXRejectReasonCode[],
];

/** Main-site X requirements, copied from routes/eligibility.ts and lib/activityPolicy.ts. Shown in advance. */
export const CHERRY_X_REQUIREMENTS = [
  { id: "account_age", label: "X account at least 90 days old", required: 90 },
  {
    id: "reach",
    label: "At least 150 followers, or at least 100 if the X account has a gold, blue or grey badge",
    required: 150,
    requiredWithBadge: 100,
  },
  { id: "posts", label: `At least ${MIN_LIFETIME_PUBLIC_POSTS} lifetime public posts`, required: MIN_LIFETIME_PUBLIC_POSTS },
  { id: "activity", label: "Crypto activity on X, and the account is not bot-like" },
  { id: "wallet", label: "A valid Solana payout wallet saved on your profile" },
] as const;

export const CHERRY_X_LOCKED_MESSAGE =
  "Your verified X profile link is locked. To change it, contact support on Telegram.";
export const CHERRY_X_REJECTED_MESSAGE =
  "Some X eligibility requirements were not met yet. You can re-check once your next check window opens (holding $RHIVE shortens the wait between checks, never auto-passes).";

const RESERVED_PATHS = new Set([
  "home", "i", "intent", "search", "explore", "notifications", "messages", "settings", "compose",
  "login", "logout", "signup", "share", "hashtag", "tos", "privacy", "about",
]);

export type ParsedXProfileLink = { handle: string; url: string };

/**
 * Accepts https://x.com/<handle> or https://twitter.com/<handle>, with or without www,
 * optional trailing slash, query or #fragment. Rejects post URLs, other sites and invalid handles.
 */
export function parseXProfileLink(raw: unknown): ParsedXProfileLink {
  const example = "Paste your X profile link, for example https://x.com/yourhandle.";
  if (typeof raw !== "string" || !raw.trim()) throw new HttpError(400, example);
  let input = raw.trim();
  if (/^(www\.)?(x|twitter)\.com\//i.test(input)) input = `https://${input}`;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new HttpError(400, `That is not a valid link. ${example}`);
  }
  if (url.protocol !== "https:") throw new HttpError(400, "The X profile link must start with https://.");
  const host = url.hostname.toLowerCase();
  if (!["x.com", "www.x.com", "twitter.com", "www.twitter.com"].includes(host)) {
    throw new HttpError(400, "Only X profile links are accepted (https://x.com/yourhandle or https://twitter.com/yourhandle).");
  }
  if (url.username || url.password || url.port) throw new HttpError(400, "That X profile link is not valid.");
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length === 0) throw new HttpError(400, "Add your X handle to the link, for example https://x.com/yourhandle.");
  if (parts.length > 1) {
    throw new HttpError(400, "Paste your X profile link (https://x.com/yourhandle), not a post or another X page.");
  }
  let handle: string;
  try {
    handle = decodeURIComponent(parts[0]!);
  } catch {
    throw new HttpError(400, "That X handle is not valid.");
  }
  handle = handle.replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{1,15}$/.test(handle) || RESERVED_PATHS.has(handle.toLowerCase())) {
    throw new HttpError(400, "That X handle is not valid. X handles use 1 to 15 letters, numbers or underscores.");
  }
  const normalized = handle.toLowerCase();
  return { handle: normalized, url: `https://x.com/${normalized}` };
}

export function isMissingCherryXTable(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const msg = (error.message ?? "").toLowerCase();
  return (
    error.code === "42P01" ||
    error.code === "PGRST205" ||
    (msg.includes("cherry_x_profile_reviews") && (msg.includes("does not exist") || msg.includes("schema cache")))
  );
}

function missingTableError(): HttpError {
  return new HttpError(503, "X verification isn't set up yet. Run the latest Supabase SQL migration first.");
}

export async function loadCherryXReview(supabase: SupabaseClient, profileId: string): Promise<CherryXReviewRow | null> {
  const row = await supabase.from("cherry_x_profile_reviews").select(REVIEW_COLUMNS).eq("profile_id", profileId).maybeSingle();
  if (row.error) {
    if (isMissingCherryXTable(row.error)) return null;
    throwDb(row.error, "load cherry x review");
  }
  return (row.data as CherryXReviewRow | null) ?? null;
}

export function cherryXStatus(row: CherryXReviewRow | null): CherryXStatus {
  return row ? row.status : "none";
}

/** Post-URL ownership is proven only when the official tweet author id equals the claimed X user id. */
export function cherryPostAuthorMatches(authorId: string | null | undefined, claimedUserId: string): boolean {
  const author = authorId?.trim() ?? "";
  const claimed = claimedUserId.trim();
  return author.length > 0 && claimed.length > 0 && author === claimed;
}

/** Drop wallet-only completion markers so an X unlock cannot restore Verified without a new X proof. */
export function clearCherryWalletOnlyEligibilityNotes(notes: Record<string, unknown>): Record<string, unknown> {
  const next = { ...notes };
  delete next["xEligibilityPassedAt"];
  delete next["walletCompletedAt"];
  next["eligibilityStatus"] = "failed";
  return next;
}

export type CherryXReviewPublic = {
  status: CherryXStatus;
  handle: string | null;
  profileUrl: string | null;
  xUserId: string | null;
  bioCode: string | null;
  bioCodeExpiresAt: string | null;
  bioVerified: boolean;
  submittedAt: string | null;
  reviewedAt: string | null;
  rejectReasonCode: string | null;
  rejectReason: string | null;
  followers: number | null;
  badgeType: string | null;
  locked: boolean;
  editableBySupportOnly: boolean;
  message: string;
};

export function rejectReasonText(row: Pick<CherryXReviewRow, "reject_reason_code" | "reject_reason">): string | null {
  const picked = CHERRY_X_REJECT_REASONS.find((r) => r.code === row.reject_reason_code)?.label ?? null;
  const written = row.reject_reason?.trim() || null;
  if (picked && written && row.reject_reason_code !== "other") return `${picked}. ${written}`;
  if (row.reject_reason_code === "other") return written ?? picked;
  return written ?? picked;
}

export function cherryXReviewPublic(row: CherryXReviewRow | null): CherryXReviewPublic {
  const status = cherryXStatus(row);
  const bioVerified = Boolean(row?.bio_verified_at);
  const showCode = status !== "approved" && Boolean(row?.bio_code);
  const message =
    status === "none"
      ? "Paste your X profile link and press Confirm to get your one-time verification code."
      : status === "pending"
        ? bioVerified
          ? "Ownership confirmed. Run Verify X & Check Eligibility to finish."
          : "Add the code below to your X bio (or a public X post), save it on X, then press Verify X & Check Eligibility."
        : status === "approved"
          ? `Your X profile is verified and linked. ${CHERRY_X_LOCKED_MESSAGE}`
          : `${rejectReasonText(row!) ?? "Some X eligibility requirements were not met yet."} ${CHERRY_X_REJECTED_MESSAGE}`;
  return {
    status,
    handle: row?.x_handle ?? null,
    profileUrl: row?.x_profile_url ?? null,
    xUserId: row?.status === "approved" ? row.x_user_id ?? null : null,
    bioCode: showCode ? row?.bio_code ?? null : null,
    bioCodeExpiresAt: showCode ? row?.bio_code_expires_at ?? null : null,
    bioVerified,
    submittedAt: row?.submitted_at ?? null,
    reviewedAt: row?.reviewed_at ?? null,
    rejectReasonCode: row?.reject_reason_code ?? null,
    rejectReason: row ? rejectReasonText(row) : null,
    followers: row?.status === "approved" ? row.x_followers ?? null : null,
    badgeType: row?.status === "approved" ? row.x_badge_type ?? null : null,
    locked: status === "approved" || bioVerified,
    editableBySupportOnly: status === "approved" || bioVerified,
    message,
  };
}

/** Approved pasted handle (lowercase) for a Cherry account, otherwise null. */
export function approvedCherryXHandle(row: CherryXReviewRow | null): string | null {
  return row?.status === "approved" && row.x_handle ? row.x_handle.toLowerCase() : null;
}

async function profileIsCherry(supabase: SupabaseClient, profileId: string): Promise<boolean> {
  const row = await supabase.from("profiles").select("cherry_id").eq("id", profileId).maybeSingle();
  if (row.error) throwDb(row.error, "load profile cherry_id");
  return isCherryProfile((row.data as { cherry_id?: string | null } | null)?.cherry_id);
}

export async function assertCherryAccount(supabase: SupabaseClient, profileId: string): Promise<void> {
  if (!(await profileIsCherry(supabase, profileId))) {
    throw new HttpError(403, "Cherry X verification is only for Cherry mini app accounts.");
  }
}

/**
 * Ensures the numeric X user ID (and handle on main-site X profiles) is not already tied
 * to another Cherry account or an existing RaidHive main-site account.
 * Never auto-merges accounts (balances may exist on either account).
 */
export async function assertUniqueXUserIdForCherry(
  supabase: SupabaseClient,
  profileId: string,
  xUserId: string,
  xHandle: string,
): Promise<void> {
  const normalizedId = xUserId.trim();
  const normalizedHandle = xHandle.trim().replace(/^@/, "").toLowerCase();

  // 1. Another Cherry review already linked to this numeric X user ID.
  const cherryConflict = await supabase
    .from("cherry_x_profile_reviews")
    .select("profile_id")
    .eq("x_user_id", normalizedId)
    .neq("profile_id", profileId)
    .maybeSingle();
  if (cherryConflict.error && !isMissingCherryXTable(cherryConflict.error)) {
    throwDb(cherryConflict.error, "check cherry x_user_id uniqueness");
  }
  if (cherryConflict.data) {
    throw new HttpError(
      409,
      "This X account is already linked to another RaidHive Cherry account. Accounts are not merged automatically; contact support on Telegram if you need help.",
    );
  }

  // 2. Any existing RaidHive profile (main-site or Cherry) already has this x_username (profiles_x_username_uidx).
  const profileConflict = await supabase
    .from("profiles")
    .select("id, cherry_id")
    .ilike("x_username", normalizedHandle)
    .neq("id", profileId)
    .maybeSingle();
  if (profileConflict.error) {
    throwDb(profileConflict.error, "check profiles x_username conflict");
  }
  if (profileConflict.data) {
    const isMainSite = !(profileConflict.data as { cherry_id?: string | null }).cherry_id;
    throw new HttpError(
      409,
      isMainSite
        ? "This X account is already linked to an existing RaidHive main-site account. Accounts are not merged automatically because balances may exist; contact support on Telegram if you need help."
        : "This X account is already linked to another RaidHive Cherry account. Accounts are not merged automatically; contact support on Telegram if you need help.",
    );
  }

  // 3. Another account's Early Adopters X OAuth token already has this numeric X user ID.
  const eaConflict = await supabase
    .from("ea_oauth_tokens")
    .select("user_id")
    .eq("x_user_id", normalizedId)
    .neq("user_id", profileId)
    .maybeSingle();
  if (!eaConflict.error && eaConflict.data) {
    throw new HttpError(
      409,
      "This X account is already linked to another RaidHive account. Accounts are not merged automatically because balances may exist; contact support on Telegram if you need help.",
    );
  }
}

/**
 * User pastes X profile link and presses Confirm:
 *  - Locked only if already approved (support/admin must reset/change).
 *  - If none, pending, or rejected: saves/updates the link and automatically issues a fresh
 *    one-time bio code valid for 24 hours.
 */
export async function submitCherryXProfile(
  supabase: SupabaseClient,
  profileId: string,
  link: ParsedXProfileLink,
  nowMs = Date.now(),
): Promise<CherryXReviewRow> {
  const existing = await loadCherryXReview(supabase, profileId);
  // Locked once the X profile is verified: approved, or ownership proven with the bio code (even if eligibility failed).
  if (existing && (existing.status === "approved" || existing.bio_verified_at)) {
    throw new HttpError(409, CHERRY_X_LOCKED_MESSAGE);
  }

  const now = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + BIO_CODE_TTL_MS).toISOString();
  const code = generateBioCode();

  // If the user was rejected and kept the exact same handle after already proving ownership,
  // still provide a fresh bio code in case they want to re-prove, while clearing old reject fields.
  const sameVerifiedHandle =
    Boolean(existing?.bio_verified_at) && existing?.x_handle?.toLowerCase() === link.handle.toLowerCase();

  const saved = await supabase
    .from("cherry_x_profile_reviews")
    .upsert(
      {
        profile_id: profileId,
        x_handle: link.handle,
        x_profile_url: link.url,
        // Re-confirming the same proven handle keeps the proven numeric X user id (recheck without a new bio code).
        x_user_id: sameVerifiedHandle ? existing!.x_user_id ?? null : null,
        bio_code: code,
        bio_code_issued_at: now,
        bio_code_expires_at: expiresAt,
        bio_verified_at: sameVerifiedHandle ? existing!.bio_verified_at : null,
        status: "pending",
        submitted_at: now,
        reviewed_at: null,
        reviewed_by: null,
        reject_reason_code: null,
        reject_reason: null,
        updated_at: now,
      },
      { onConflict: "profile_id" },
    )
    .select(REVIEW_COLUMNS)
    .maybeSingle();
  if (saved.error) {
    if (isMissingCherryXTable(saved.error)) throw missingTableError();
    throwDb(saved.error, "save cherry x profile");
  }
  return saved.data as CherryXReviewRow;
}

/**
 * Recompute a Cherry account's RaidHive Verified state after admin changes.
 * Main-site X eligibility rules apply: approved X + valid Solana wallet -> verified;
 * approved X without wallet -> pending; rejected -> rejected. Scoped to cherry_id IS NOT NULL.
 */
export async function recomputeCherryVerified(supabase: SupabaseClient, profileId: string) {
  const prof = await supabase
    .from("profiles")
    .select("cherry_id, wallet_address, verification_status, is_crypto_verified")
    .eq("id", profileId)
    .maybeSingle();
  if (prof.error) throwDb(prof.error, "load profile for cherry verification sync");
  if (!prof.data || !isCherryProfile((prof.data as { cherry_id?: string | null }).cherry_id)) {
    throw new HttpError(403, "Cherry verification is only for Cherry mini app accounts.");
  }

  const review = await loadCherryXReview(supabase, profileId);
  const xStatus = cherryXStatus(review);
  const hasWallet = walletValid((prof.data as { wallet_address?: string | null }).wallet_address);

  let nextStatus: "verified" | "pending" | "rejected";
  let nextVerified: boolean;
  if (xStatus === "approved" && hasWallet) {
    nextStatus = "verified";
    nextVerified = true;
  } else if (xStatus === "rejected") {
    nextStatus = "rejected";
    nextVerified = false;
  } else {
    nextStatus = "pending";
    nextVerified = false;
  }

  const updated = await supabase
    .from("profiles")
    .update({
      verification_status: nextStatus,
      is_crypto_verified: nextVerified,
    })
    .eq("id", profileId)
    .not("cherry_id", "is", null)
    .select("verification_status, is_crypto_verified")
    .maybeSingle();
  if (updated.error) throwDb(updated.error, "sync cherry verification");
  return readProfileVerification(supabase, profileId);
}

async function setCherryFollowers(supabase: SupabaseClient, profileId: string, followers: number, badge: string | null) {
  const patch: Record<string, unknown> = { x_followers: followers };
  if (badge) patch["x_badge_type"] = badge;
  const prof = await supabase.from("profiles").update(patch).eq("id", profileId).not("cherry_id", "is", null);
  if (prof.error) throwDb(prof.error, "save cherry x followers");
}

/** Admin manual approve fallback: record follower count, optional numeric x_user_id and badge. */
export async function approveCherryXReview(
  supabase: SupabaseClient,
  profileId: string,
  input: { followers: number; badgeType?: string | null; xUserId?: string | null; adminWallet?: string | null },
): Promise<CherryXReviewRow> {
  await assertCherryAccount(supabase, profileId);
  const existing = await loadCherryXReview(supabase, profileId);
  if (!existing) throw new HttpError(404, "No X profile link submitted for this Cherry account.");
  const xUserId = input.xUserId?.trim() || existing.x_user_id || null;
  if (xUserId) {
    await assertUniqueXUserIdForCherry(supabase, profileId, xUserId, existing.x_handle);
  }
  const now = new Date().toISOString();
  const badge = input.badgeType ?? null;
  const updated = await supabase
    .from("cherry_x_profile_reviews")
    .update({
      status: "approved",
      x_user_id: xUserId,
      reviewed_at: now,
      reviewed_by: input.adminWallet ?? null,
      reject_reason_code: null,
      reject_reason: null,
      x_followers: input.followers,
      x_badge_type: badge,
      updated_at: now,
    })
    .eq("profile_id", profileId)
    .select(REVIEW_COLUMNS)
    .maybeSingle();
  if (updated.error) {
    if (updated.error.code === "23505") {
      throw new HttpError(409, "This X account is already linked to another RaidHive Cherry account.");
    }
    throwDb(updated.error, "approve cherry x review");
  }
  await setCherryFollowers(supabase, profileId, input.followers, badge);
  await recomputeCherryVerified(supabase, profileId);
  await syncClaimedCallerIdentity(supabase, profileId, existing.x_handle);
  return updated.data as CherryXReviewRow;
}

export async function rejectCherryXReview(
  supabase: SupabaseClient,
  profileId: string,
  input: { reasonCode: string; reason?: string | null; adminWallet?: string | null },
): Promise<CherryXReviewRow> {
  await assertCherryAccount(supabase, profileId);
  const existing = await loadCherryXReview(supabase, profileId);
  if (!existing) throw new HttpError(404, "No X profile link submitted for this Cherry account.");
  const now = new Date().toISOString();
  const updated = await supabase
    .from("cherry_x_profile_reviews")
    .update({
      status: "rejected",
      x_user_id: null,
      reviewed_at: now,
      reviewed_by: input.adminWallet ?? null,
      reject_reason_code: input.reasonCode,
      reject_reason: input.reason?.trim() || null,
      x_followers: null,
      updated_at: now,
    })
    .eq("profile_id", profileId)
    .select(REVIEW_COLUMNS)
    .maybeSingle();
  if (updated.error) throwDb(updated.error, "reject cherry x review");
  await setCherryFollowers(supabase, profileId, 0, null);
  await recomputeCherryVerified(supabase, profileId);
  await syncClaimedCallerIdentity(supabase, profileId, null);
  return updated.data as CherryXReviewRow;
}

/** Admin change (new link, back to pending with fresh bio code) or reset (delete so user can paste again). */
export async function adminChangeCherryXReview(
  supabase: SupabaseClient,
  profileId: string,
  link: ParsedXProfileLink | null,
  adminWallet?: string | null,
): Promise<CherryXReviewRow | null> {
  await assertCherryAccount(supabase, profileId);
  if (link === null) {
    const del = await supabase.from("cherry_x_profile_reviews").delete().eq("profile_id", profileId);
    if (del.error) throwDb(del.error, "reset cherry x review");
  } else {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + BIO_CODE_TTL_MS).toISOString();
    const up = await supabase.from("cherry_x_profile_reviews").upsert(
      {
        profile_id: profileId,
        x_handle: link.handle,
        x_profile_url: link.url,
        x_user_id: null,
        bio_code: generateBioCode(),
        bio_code_issued_at: now,
        bio_code_expires_at: expiresAt,
        bio_verified_at: null,
        status: "pending",
        submitted_at: now,
        reviewed_at: null,
        reviewed_by: adminWallet ?? null,
        reject_reason_code: null,
        reject_reason: null,
        x_followers: null,
        x_badge_type: null,
        updated_at: now,
      },
      { onConflict: "profile_id" },
    );
    if (up.error) throwDb(up.error, "change cherry x review");
  }
  await setCherryFollowers(supabase, profileId, 0, null);
  await recomputeCherryVerified(supabase, profileId);
  await syncClaimedCallerIdentity(supabase, profileId, null);
  return loadCherryXReview(supabase, profileId);
}

/**
 * Caller identity for a Cherry account that already claimed a caller profile:
 * identity verified only when the approved X handle equals the claimed caller handle (platform x).
 */
export async function syncClaimedCallerIdentity(
  supabase: SupabaseClient,
  profileId: string,
  approvedHandle: string | null,
): Promise<void> {
  try {
    const claimed = await supabase.from("callers").select("id, handle, platform").eq("profile_id", profileId);
    if (claimed.error || !claimed.data) return;
    for (const c of claimed.data as { id: string; handle: string; platform?: string | null }[]) {
      const match =
        approvedHandle !== null &&
        (c.platform ?? "x") === "x" &&
        c.handle.trim().replace(/^@/, "").toLowerCase() === approvedHandle.toLowerCase();
      await supabase.from("callers").update({ is_identity_verified: match }).eq("id", c.id);
    }
  } catch {
    // Caller identity is best effort; the next claim recomputes it.
  }
}

/**
 * Cherry account identity for callers: the approved X handle, plus review status.
 * cherry=false for X-only profiles.
 */
export async function cherryCallerIdentity(
  supabase: SupabaseClient,
  profileId: string,
): Promise<{ cherry: boolean; status: CherryXStatus; approvedHandle: string | null; handle: string | null }> {
  if (!(await profileIsCherry(supabase, profileId))) {
    return { cherry: false, status: "none", approvedHandle: null, handle: null };
  }
  const review = await loadCherryXReview(supabase, profileId);
  return {
    cherry: true,
    status: cherryXStatus(review),
    approvedHandle: approvedCherryXHandle(review),
    handle: review?.x_handle ?? null,
  };
}

/**
 * Admin/support unlock for a Cherry account's X profile link.
 * Clears the lock (approved status and bio_verified_at) and the saved X link by deleting the review row,
 * and clears profiles.x_username only on that Cherry profile so a newly proven link can be saved.
 * Balances, wallet and other accounts are never touched; X-only main-site profiles are refused.
 */
export async function adminUnlockCherryXLink(supabase: SupabaseClient, profileId: string) {
  await assertCherryAccount(supabase, profileId);
  const before = await loadCherryXReview(supabase, profileId);
  const prof = await supabase
    .from("profiles")
    .select("x_username, ai_verification_notes")
    .eq("id", profileId)
    .not("cherry_id", "is", null)
    .maybeSingle();
  if (prof.error) throwDb(prof.error, "load cherry profile for x unlock");
  const del = await supabase.from("cherry_x_profile_reviews").delete().eq("profile_id", profileId);
  if (del.error) throwDb(del.error, "unlock cherry x review");
  const notes = ((prof.data as { ai_verification_notes?: Record<string, unknown> | null } | null)?.ai_verification_notes ??
    {}) as Record<string, unknown>;
  const cleared = await supabase
    .from("profiles")
    .update({
      x_username: null,
      ai_verification_notes: clearCherryWalletOnlyEligibilityNotes(notes),
    })
    .eq("id", profileId)
    .not("cherry_id", "is", null);
  if (cleared.error) throwDb(cleared.error, "clear cherry profile x_username");
  await recomputeCherryVerified(supabase, profileId);
  await syncClaimedCallerIdentity(supabase, profileId, null);
  return {
    previousHandle: before?.x_handle ?? null,
    previousStatus: before?.status ?? null,
    previousProfileXUsername: (prof.data as { x_username?: string | null } | null)?.x_username ?? null,
  };
}
