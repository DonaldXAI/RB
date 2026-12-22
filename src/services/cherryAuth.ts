import { createHash, randomBytes } from "node:crypto";
import {
  LaunchTokenError,
  verifyLaunchToken,
  type VerifyLaunchTokenOptions,
} from "@cherrydotfun/miniapp-sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assertWalletAddress, createEphemeralSupabase, HttpError, throwDb } from "../config.js";
import { fetchCherryAccountCreatedAt, recordCherryAccountCreatedAt } from "./cherryEligibility.js";

/** Exact contract Part B (raidhive frontend) expects from POST /api/auth/cherry. */
export type CherrySessionPayload = {
  ok: true;
  session: {
    access_token: string;
    refresh_token: string;
    expires_at: number;
  };
  profileId: string;
  xLinked: boolean;
};

export type CherryAuthDeps = {
  supabase: SupabaseClient;
  appId: string;
  verifyOptions?: Omit<VerifyLaunchTokenOptions, "appId" | "expectedAppId">;
  /**
   * Factory for a throwaway client used only for verifyOtp.
   * Defaults to createEphemeralSupabase so the shared service-role client
   * never receives a user session in memory.
   */
  createSessionClient?: () => SupabaseClient;
  /**
   * Reads the person's Cherry account creation date for Cherry eligibility.
   * Defaults to GET https://chat.cherry.fun/api/miniapp/me with the verified launch token.
   */
  fetchCherryCreatedAt?: (
    launchToken: string,
    expectedCherryId: string | null,
  ) => Promise<{ ok: boolean; createdAt: string | null }>;
};

type ProfileRow = {
  id: string;
  cherry_id: string | null;
  wallet_address: string | null;
  x_username: string | null;
  is_banned: boolean | null;
};

/** Deterministic auth email for Cherry-backed users (no X required). */
export function cherryAuthEmail(cherryKey: string): string {
  const digest = createHash("sha256").update(`raidhive:cherry:${cherryKey}`).digest("hex").slice(0, 40);
  return `cherry_${digest}@users.raidhive.internal`;
}

/** Preferred durable key: cherry_id when present, else identity wallet (sub). */
export function cherryIdentityKey(claims: { cherry_id?: string; sub?: string }): string {
  const key = (claims.cherry_id ?? claims.sub ?? "").trim();
  if (!key) throw new HttpError(401, "TOKEN_INVALID");
  return key;
}

/** Prefer payment wallet from verified claims; fall back to identity wallet (sub). */
export function walletFromVerifiedClaims(claims: {
  payment_wallet?: string;
  sub?: string;
}): string | null {
  const raw = (claims.payment_wallet ?? claims.sub ?? "").trim();
  if (!raw) return null;
  try {
    return assertWalletAddress(raw);
  } catch {
    return null;
  }
}

function xLinkedFromProfile(profile: Pick<ProfileRow, "x_username">): boolean {
  return Boolean(profile.x_username?.trim());
}

async function loadProfileByCherryId(
  supabase: SupabaseClient,
  cherryKey: string,
): Promise<ProfileRow | null> {
  const row = await supabase
    .from("profiles")
    .select("id, cherry_id, wallet_address, x_username, is_banned")
    .eq("cherry_id", cherryKey)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load profile by cherry_id");
  return (row.data as ProfileRow | null) ?? null;
}

async function loadProfileById(supabase: SupabaseClient, id: string): Promise<ProfileRow | null> {
  const row = await supabase
    .from("profiles")
    .select("id, cherry_id, wallet_address, x_username, is_banned")
    .eq("id", id)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load profile by id");
  return (row.data as ProfileRow | null) ?? null;
}

/**
 * Attach wallet from verified Cherry claims only.
 * Never trusts the browser. Keeps one-wallet lock: existing wallet is not overwritten;
 * exclusivity conflicts return 409.
 */
async function applyVerifiedWallet(
  supabase: SupabaseClient,
  profile: ProfileRow,
  claimWallet: string | null,
): Promise<ProfileRow> {
  if (!claimWallet) return profile;

  const existing = profile.wallet_address?.trim() || null;
  if (existing) {
    // Locked: do not rewrite payout wallet when Cherry payment wallet differs.
    return profile;
  }

  const conflict = await supabase
    .from("profiles")
    .select("id")
    .eq("wallet_address", claimWallet)
    .neq("id", profile.id)
    .maybeSingle();
  if (conflict.error) throwDb(conflict.error, "check cherry wallet exclusivity");
  if (conflict.data) {
    throw new HttpError(409, "This Solana wallet is already linked to another RaidHive account.");
  }

  const updated = await supabase
    .from("profiles")
    .update({ wallet_address: claimWallet })
    .eq("id", profile.id)
    .is("wallet_address", null)
    .select("id, cherry_id, wallet_address, x_username, is_banned")
    .maybeSingle();
  if (updated.error) {
    const msg = updated.error.message.toLowerCase();
    if (msg.includes("profiles_wallet_uidx") || msg.includes("duplicate")) {
      throw new HttpError(409, "This Solana wallet is already linked to another RaidHive account.");
    }
    throwDb(updated.error, "link cherry wallet");
  }
  return (updated.data as ProfileRow | null) ?? profile;
}

function isCherryProvisionedAuthUser(user: {
  app_metadata?: Record<string, unknown> | null;
} | null | undefined): boolean {
  const meta = user?.app_metadata ?? {};
  if (meta.provider === "cherry") return true;
  const providers = meta.providers;
  return Array.isArray(providers) && providers.includes("cherry");
}

function normalizeAuthEmail(email: string | null | undefined): string {
  return (email ?? "").trim().toLowerCase();
}

/**
 * Find the auth user for an exact email without creating one.
 * supabase-js listUsers only pages; it does not filter. Match the email exactly
 * so a different mailbox is never treated as this Cherry identity.
 */
async function findAuthUserByExactEmail(
  supabase: SupabaseClient,
  email: string,
): Promise<{ id: string; email?: string | null; app_metadata?: Record<string, unknown> | null } | null> {
  const wanted = normalizeAuthEmail(email);
  const perPage = 200;
  const maxPages = 200;

  for (let page = 1; page <= maxPages; page++) {
    const listed = await supabase.auth.admin.listUsers({ page, perPage });
    if (listed.error) {
      console.error(`[cherry-auth] listUsers failed: ${listed.error.message}`);
      throw new HttpError(500, "Something went wrong");
    }
    const users = listed.data.users ?? [];
    const match = users.find((user) => normalizeAuthEmail(user.email) === wanted);
    if (match?.id) return match;
    // An empty page is the end. Do not stop on a short page: Auth may cap perPage.
    if (users.length === 0) return null;
  }

  console.error("[cherry-auth] listUsers exceeded page cap before the synthetic email lookup finished");
  throw new HttpError(500, "Something went wrong");
}

/**
 * Resolve an existing auth user for the synthetic Cherry email only when that
 * user was provisioned by this path (`app_metadata.provider = cherry`).
 * Occupancy of the publicly computable mailbox alone is not enough — otherwise
 * a squatted signup would receive the victim's launch-token session.
 *
 * Do not call generateLink here. Admin magic-link creates a missing user, and
 * that new user is not Cherry-provisioned.
 */
async function resolveCherryAuthUserByEmail(
  supabase: SupabaseClient,
  email: string,
): Promise<{ id: string } | "missing" | "foreign"> {
  const found = await findAuthUserByExactEmail(supabase, email);
  if (!found?.id) return "missing";

  const full = await supabase.auth.admin.getUserById(found.id);
  if (full.error || !full.data.user) {
    console.error(`[cherry-auth] getUserById failed: ${full.error?.message ?? "no user"}`);
    throw new HttpError(500, "Something went wrong");
  }
  if (normalizeAuthEmail(full.data.user.email) !== normalizeAuthEmail(email)) return "foreign";
  if (!isCherryProvisionedAuthUser(full.data.user)) return "foreign";
  return { id: full.data.user.id };
}

function isUnusedSyntheticOccupant(profile: ProfileRow | null, cherryKey: string): boolean {
  if (!profile) return true;
  if (profile.is_banned === true) return false;
  if (profile.x_username?.trim()) return false;
  if (profile.wallet_address?.trim()) return false;
  if (profile.cherry_id && profile.cherry_id !== cherryKey) return false;
  return true;
}

/**
 * Recover only the unused non-Cherry occupant of this identity's synthetic email.
 * That is the orphan left when magic-link lookup created the user. A real
 * account on a different mailbox is never selected, because lookup is an exact
 * email match. An occupant that already linked X, a wallet, a ban, or another
 * cherry_id stays foreign and still returns 409.
 *
 * Unused occupants are deleted and replaced by createUser, so a password the
 * occupant set cannot keep the Cherry session. If the profile already carries
 * this cherry_id, stamp Cherry app_metadata and keep that user.
 */
async function recoverSyntheticCherryOrphan(
  supabase: SupabaseClient,
  email: string,
  cherryKey: string,
): Promise<{ id: string } | "cleared" | null> {
  const found = await findAuthUserByExactEmail(supabase, email);
  if (!found?.id) return "cleared";

  const full = await supabase.auth.admin.getUserById(found.id);
  if (full.error || !full.data.user) {
    console.error(`[cherry-auth] getUserById failed: ${full.error?.message ?? "no user"}`);
    throw new HttpError(500, "Something went wrong");
  }
  if (normalizeAuthEmail(full.data.user.email) !== normalizeAuthEmail(email)) return null;
  if (isCherryProvisionedAuthUser(full.data.user)) return { id: full.data.user.id };

  const profile = await loadProfileById(supabase, full.data.user.id);
  if (!isUnusedSyntheticOccupant(profile, cherryKey)) return null;

  if (profile?.cherry_id === cherryKey) {
    const updated = await supabase.auth.admin.updateUserById(full.data.user.id, {
      email_confirm: true,
      app_metadata: { provider: "cherry", providers: ["cherry"] },
      user_metadata: { cherry_id: cherryKey, provider: "cherry" },
    });
    if (updated.error || !updated.data.user?.id) {
      console.error(`[cherry-auth] orphan metadata update failed: ${updated.error?.message ?? "no user"}`);
      throw new HttpError(500, "Something went wrong");
    }
    return { id: updated.data.user.id };
  }

  const removed = await supabase.auth.admin.deleteUser(full.data.user.id);
  if (removed.error) {
    console.error(`[cherry-auth] orphan delete failed: ${removed.error.message}`);
    const raced = await resolveCherryAuthUserByEmail(supabase, email);
    if (raced !== "missing" && raced !== "foreign") return raced;
    throw new HttpError(500, "Something went wrong");
  }
  return "cleared";
}

async function createCherryAuthUser(
  supabase: SupabaseClient,
  cherryKey: string,
  email: string,
  displayName: string | undefined,
): Promise<{ id: string } | "exists"> {
  const password = randomBytes(32).toString("base64url");
  const created = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      cherry_id: cherryKey,
      display_name: displayName ?? null,
      provider: "cherry",
    },
    app_metadata: {
      provider: "cherry",
      providers: ["cherry"],
    },
  });

  if (created.error) {
    const msg = created.error.message.toLowerCase();
    if (msg.includes("already") || msg.includes("registered") || created.error.status === 422) {
      return "exists";
    }
    console.error(`[cherry-auth] createUser failed: ${created.error.message}`);
    throw new HttpError(500, "Something went wrong");
  }

  if (!created.data.user?.id) throw new HttpError(500, "Something went wrong");
  return { id: created.data.user.id };
}

async function ensureAuthUser(
  supabase: SupabaseClient,
  cherryKey: string,
  displayName: string | undefined,
): Promise<{ id: string; email: string }> {
  const email = cherryAuthEmail(cherryKey);

  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = await resolveCherryAuthUserByEmail(supabase, email);
    if (existing !== "missing" && existing !== "foreign") return { id: existing.id, email };

    if (existing === "foreign") {
      const recovered = await recoverSyntheticCherryOrphan(supabase, email, cherryKey);
      if (recovered && recovered !== "cleared") return { id: recovered.id, email };
      if (recovered !== "cleared") {
        throw new HttpError(409, "This Cherry identity is already linked to another RaidHive account");
      }
    }

    const created = await createCherryAuthUser(supabase, cherryKey, email, displayName);
    if (created !== "exists") return { id: created.id, email };
  }

  const raced = await resolveCherryAuthUserByEmail(supabase, email);
  if (raced !== "missing" && raced !== "foreign") return { id: raced.id, email };
  if (raced === "foreign") {
    throw new HttpError(409, "This Cherry identity is already linked to another RaidHive account");
  }
  throw new HttpError(500, "Something went wrong");
}

async function ensureProfileRow(
  supabase: SupabaseClient,
  userId: string,
  cherryKey: string,
): Promise<ProfileRow> {
  const existing = await loadProfileById(supabase, userId);
  if (existing) {
    if (existing.is_banned === true) throw new HttpError(403, "This profile is banned");
    if (existing.cherry_id && existing.cherry_id !== cherryKey) {
      throw new HttpError(409, "This account is already linked to a different Cherry identity");
    }
    if (!existing.cherry_id) {
      const patched = await supabase
        .from("profiles")
        .update({ cherry_id: cherryKey })
        .eq("id", userId)
        .is("cherry_id", null)
        .select("id, cherry_id, wallet_address, x_username, is_banned")
        .maybeSingle();
      if (patched.error) {
        const msg = patched.error.message.toLowerCase();
        if (msg.includes("profiles_cherry_id") || msg.includes("duplicate")) {
          throw new HttpError(409, "This Cherry identity is already linked to another RaidHive account");
        }
        throwDb(patched.error, "set profile cherry_id");
      }
      return (patched.data as ProfileRow | null) ?? { ...existing, cherry_id: cherryKey };
    }
    return existing;
  }

  // Signup trigger may already have created the row; insert if missing.
  const inserted = await supabase
    .from("profiles")
    .insert({ id: userId, cherry_id: cherryKey })
    .select("id, cherry_id, wallet_address, x_username, is_banned")
    .maybeSingle();
  if (inserted.error) {
    const msg = inserted.error.message.toLowerCase();
    if (msg.includes("duplicate") || inserted.error.code === "23505") {
      const again = await loadProfileById(supabase, userId);
      if (again) {
        if (again.is_banned === true) throw new HttpError(403, "This profile is banned");
        return again;
      }
    }
    if (msg.includes("profiles_cherry_id")) {
      throw new HttpError(409, "This Cherry identity is already linked to another RaidHive account");
    }
    throwDb(inserted.error, "create cherry profile");
  }
  if (!inserted.data) throw new HttpError(500, "Something went wrong");
  return inserted.data as ProfileRow;
}

async function authEmailForProfile(supabase: SupabaseClient, profileId: string): Promise<string> {
  const user = await supabase.auth.admin.getUserById(profileId);
  if (user.error || !user.data.user?.email) {
    console.error(`[cherry-auth] getUserById failed: ${user.error?.message ?? "no email"}`);
    throw new HttpError(500, "Something went wrong");
  }
  return user.data.user.email;
}

/**
 * Issue a real Supabase session (access + refresh) for an existing auth user.
 * Uses admin magic-link hashed_token → verifyOtp on a throwaway client
 * (never the shared service-role client).
 */
export async function issueSupabaseSession(
  supabase: SupabaseClient,
  email: string,
  createSessionClient: () => SupabaseClient = createEphemeralSupabase,
): Promise<{ access_token: string; refresh_token: string; expires_at: number }> {
  const link = await supabase.auth.admin.generateLink({
    type: "magiclink",
    email,
  });
  if (link.error) {
    console.error(`[cherry-auth] generateLink failed: ${link.error.message}`);
    throw new HttpError(500, "Something went wrong");
  }

  const hashed = link.data.properties?.hashed_token;
  if (!hashed) {
    console.error("[cherry-auth] generateLink missing hashed_token");
    throw new HttpError(500, "Something went wrong");
  }

  // Critical: do not call verifyOtp on the shared service-role client.
  const mintClient = createSessionClient();
  const verified = await mintClient.auth.verifyOtp({
    type: "email",
    token_hash: hashed,
  });
  if (verified.error || !verified.data.session) {
    console.error(`[cherry-auth] verifyOtp failed: ${verified.error?.message ?? "no session"}`);
    throw new HttpError(500, "Something went wrong");
  }

  const session = verified.data.session;
  const expiresAt =
    typeof session.expires_at === "number"
      ? session.expires_at
      : Math.floor(Date.now() / 1000) + (session.expires_in ?? 3600);

  return {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: expiresAt,
  };
}

/**
 * Resolve profile by durable Cherry identity only (`cherry_id ?? sub`).
 *
 * Never adopt or rebind a profile because a transferable wallet matches:
 * - not via `wallet_address = sub`
 * - not via upgrading a legacy `cherry_id = sub` row when a later token
 *   presents a different `cherry_id` with the same `sub`
 *
 * JWT verification does not prove that `sub` belongs to the stable person id,
 * so those joins would mint another account's session.
 */
export async function findOrCreateCherryProfile(
  deps: Pick<CherryAuthDeps, "supabase">,
  claims: { cherry_id?: string; payment_wallet?: string; sub?: string; user?: { display_name?: string } },
): Promise<ProfileRow> {
  const { supabase } = deps;
  const claimWallet = walletFromVerifiedClaims(claims);
  const stableId = (claims.cherry_id ?? "").trim() || null;
  const sub = (claims.sub ?? "").trim() || null;
  const preferredKey = cherryIdentityKey(claims);

  const existing = await loadProfileByCherryId(supabase, preferredKey);
  if (existing) {
    if (existing.is_banned === true) throw new HttpError(403, "This profile is banned");
    return applyVerifiedWallet(supabase, existing, claimWallet);
  }

  // Ban check only: a legacy row may be keyed by sub. Never adopt/upgrade it
  // (that would reopen wallet-based session takeover), but do not let a banned
  // person mint a fresh profile by presenting a later cherry_id with the same sub.
  if (stableId && sub && stableId !== sub) {
    const legacy = await loadProfileByCherryId(supabase, sub);
    if (legacy?.is_banned === true) {
      throw new HttpError(403, "This profile is banned");
    }
  }

  const authUser = await ensureAuthUser(supabase, preferredKey, claims.user?.display_name);
  const profile = await ensureProfileRow(supabase, authUser.id, preferredKey);
  return applyVerifiedWallet(supabase, profile, claimWallet);
}

export async function exchangeCherryLaunchToken(
  token: string,
  deps: CherryAuthDeps,
): Promise<CherrySessionPayload> {
  if (!deps.appId.trim()) {
    throw new HttpError(503, "Cherry auth is not configured");
  }

  let claims;
  try {
    claims = await verifyLaunchToken(token, {
      appId: deps.appId,
      ...deps.verifyOptions,
    });
  } catch (err) {
    if (err instanceof LaunchTokenError) {
      if (err.code === "JWKS_UNAVAILABLE") {
        throw new HttpError(503, err.code, { code: err.code });
      }
      throw new HttpError(401, err.code, { code: err.code });
    }
    throw new HttpError(401, "INVALID_TOKEN", { code: "INVALID_TOKEN" });
  }

  const profile = await findOrCreateCherryProfile(deps, claims);
  // Cherry eligibility: store the Cherry account creation date read by this backend.
  // Started alongside session creation; a failure never blocks sign-in.
  const cherryClaims = claims as { cherry_id?: string };
  const cherryCreatedAtRead = (
    deps.fetchCherryCreatedAt ??
    ((launchToken: string, expectedCherryId: string | null) =>
      fetchCherryAccountCreatedAt(launchToken, { expectedCherryId }))
  )(token, cherryClaims.cherry_id?.trim() || null).catch(() => ({ ok: false, createdAt: null }));
  // Use the existing auth user's email (not a recomputed cherryAuthEmail).
  const email = await authEmailForProfile(deps.supabase, profile.id);
  const session = await issueSupabaseSession(
    deps.supabase,
    email,
    deps.createSessionClient ?? createEphemeralSupabase,
  );
  await recordCherryAccountCreatedAt(deps.supabase, profile.id, await cherryCreatedAtRead);

  return {
    ok: true,
    session: {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: session.expires_at,
    },
    profileId: profile.id,
    xLinked: xLinkedFromProfile(profile),
  };
}
