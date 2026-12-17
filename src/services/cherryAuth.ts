import { createHash, randomBytes } from "node:crypto";
import {
  LaunchTokenError,
  verifyLaunchToken,
  type VerifyLaunchTokenOptions,
} from "@cherrydotfun/miniapp-sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assertWalletAddress, createEphemeralSupabase, HttpError, throwDb } from "../config.js";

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

async function loadProfileByWallet(
  supabase: SupabaseClient,
  wallet: string,
): Promise<ProfileRow | null> {
  const row = await supabase
    .from("profiles")
    .select("id, cherry_id, wallet_address, x_username, is_banned")
    .eq("wallet_address", wallet)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load profile by wallet");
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

/** Upgrade a legacy sub-keyed row to the stable cherry_id once Cherry starts sending it. */
async function upgradeCherryId(
  supabase: SupabaseClient,
  profile: ProfileRow,
  stableCherryId: string,
): Promise<ProfileRow> {
  if (profile.cherry_id === stableCherryId) return profile;

  const updated = await supabase
    .from("profiles")
    .update({ cherry_id: stableCherryId })
    .eq("id", profile.id)
    .eq("cherry_id", profile.cherry_id as string)
    .select("id, cherry_id, wallet_address, x_username, is_banned")
    .maybeSingle();
  if (updated.error) {
    const msg = updated.error.message.toLowerCase();
    if (msg.includes("profiles_cherry_id") || msg.includes("duplicate")) {
      throw new HttpError(409, "This Cherry identity is already linked to another RaidHive account");
    }
    throwDb(updated.error, "upgrade profile cherry_id");
  }
  return (updated.data as ProfileRow | null) ?? { ...profile, cherry_id: stableCherryId };
}

async function resolveAuthUserIdByEmail(supabase: SupabaseClient, email: string): Promise<string | null> {
  const link = await supabase.auth.admin.generateLink({ type: "magiclink", email });
  if (link.error) return null;
  return link.data.user?.id ?? null;
}

async function ensureAuthUser(
  supabase: SupabaseClient,
  cherryKey: string,
  displayName: string | undefined,
): Promise<{ id: string; email: string }> {
  const email = cherryAuthEmail(cherryKey);

  const existingId = await resolveAuthUserIdByEmail(supabase, email);
  if (existingId) return { id: existingId, email };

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
      const raced = await resolveAuthUserIdByEmail(supabase, email);
      if (raced) return { id: raced, email };
    }
    console.error(`[cherry-auth] createUser failed: ${created.error.message}`);
    throw new HttpError(500, "Something went wrong");
  }

  if (!created.data.user?.id) throw new HttpError(500, "Something went wrong");
  return { id: created.data.user.id, email };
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
 * Resolve profile by durable cherry_id, with migration from legacy sub-keyed rows
 * and a wallet fallback so wallet switches under the same person stay linked.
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

  // 1) Exact match on preferred key (cherry_id ?? sub).
  let profile = await loadProfileByCherryId(supabase, preferredKey);
  if (profile) {
    if (profile.is_banned === true) throw new HttpError(403, "This profile is banned");
    return applyVerifiedWallet(supabase, profile, claimWallet);
  }

  // 2) Token now has cherry_id, but an earlier login stored cherry_id = sub.
  if (stableId && sub && stableId !== sub) {
    const legacy = await loadProfileByCherryId(supabase, sub);
    if (legacy) {
      if (legacy.is_banned === true) throw new HttpError(403, "This profile is banned");
      profile = await upgradeCherryId(supabase, legacy, stableId);
      return applyVerifiedWallet(supabase, profile, claimWallet);
    }
  }

  // 3) Same person, wallet already linked (e.g. token only has sub after upgrade).
  if (sub) {
    const byWallet = await loadProfileByWallet(supabase, sub);
    if (byWallet) {
      if (byWallet.is_banned === true) throw new HttpError(403, "This profile is banned");
      if (
        stableId &&
        byWallet.cherry_id &&
        byWallet.cherry_id !== stableId &&
        byWallet.cherry_id !== sub
      ) {
        throw new HttpError(409, "This Solana wallet is already linked to another RaidHive account.");
      }
      if (stableId && byWallet.cherry_id === sub) {
        profile = await upgradeCherryId(supabase, byWallet, stableId);
        return applyVerifiedWallet(supabase, profile, claimWallet);
      }
      if (stableId && !byWallet.cherry_id) {
        const patched = await supabase
          .from("profiles")
          .update({ cherry_id: stableId })
          .eq("id", byWallet.id)
          .is("cherry_id", null)
          .select("id, cherry_id, wallet_address, x_username, is_banned")
          .maybeSingle();
        if (patched.error) {
          const msg = patched.error.message.toLowerCase();
          if (msg.includes("profiles_cherry_id") || msg.includes("duplicate")) {
            throw new HttpError(409, "This Cherry identity is already linked to another RaidHive account");
          }
          throwDb(patched.error, "set cherry_id from wallet match");
        }
        profile = (patched.data as ProfileRow | null) ?? { ...byWallet, cherry_id: stableId };
        return applyVerifiedWallet(supabase, profile, claimWallet);
      }
      return applyVerifiedWallet(supabase, byWallet, claimWallet);
    }
  }

  const authUser = await ensureAuthUser(supabase, preferredKey, claims.user?.display_name);
  profile = await ensureProfileRow(supabase, authUser.id, preferredKey);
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
  // Use the existing auth user's email (survives sub → cherry_id upgrades).
  const email = await authEmailForProfile(deps.supabase, profile.id);
  const session = await issueSupabaseSession(
    deps.supabase,
    email,
    deps.createSessionClient ?? createEphemeralSupabase,
  );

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
