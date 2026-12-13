import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { config, HttpError, supabase, throwDb } from "../config.js";
import { earlyAdoptersConfig } from "../lib/earlyAdopters/config.js";
import { EA_MIN_FOLLOWERS } from "../lib/earlyAdopters/constants.js";

const X_AUTH = "https://twitter.com/i/oauth2/authorize";
const X_TOKEN = "https://api.twitter.com/2/oauth2/token";
const X_ME = "https://api.twitter.com/2/users/me";

function b64url(buf: Buffer): string {
  return buf.toString("base64url");
}

function signState(payload: string): string {
  return createHmac("sha256", config.SUPABASE_SERVICE_ROLE_KEY).update(payload).digest("base64url");
}

export function buildOAuthStart(userId: string): { url: string; state: string } {
  const ea = earlyAdoptersConfig();
  if (!ea.oauthConfigured) throw new HttpError(503, "X OAuth is not configured for Early Adopters");

  const codeVerifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(codeVerifier).digest());
  const exp = Date.now() + 15 * 60 * 1000;
  const payload = b64url(Buffer.from(JSON.stringify({ userId, exp, codeVerifier }), "utf8"));
  const state = `${payload}.${signState(payload)}`;

  const params = new URLSearchParams({
    response_type: "code",
    client_id: ea.clientId,
    redirect_uri: ea.oauthCallback,
    scope: "tweet.read users.read offline.access",
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return { url: `${X_AUTH}?${params.toString()}`, state };
}

function parseState(state: string): { userId: string; codeVerifier: string } {
  const [payload, sig] = state.split(".");
  if (!payload || !sig) throw new HttpError(400, "Invalid OAuth state");
  const expected = signState(payload);
  try {
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error("bad sig");
  } catch {
    throw new HttpError(400, "Invalid OAuth state");
  }
  const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
    userId: string;
    exp: number;
    codeVerifier: string;
  };
  if (Date.now() > parsed.exp) throw new HttpError(400, "OAuth state expired");
  return { userId: parsed.userId, codeVerifier: parsed.codeVerifier };
}

export async function exchangeOAuthCallback(code: string, state: string) {
  const { userId, codeVerifier } = parseState(state);
  const ea = earlyAdoptersConfig();

  const body = new URLSearchParams({
    code,
    grant_type: "authorization_code",
    client_id: ea.clientId,
    redirect_uri: ea.oauthCallback,
    code_verifier: codeVerifier,
  });
  const basic = Buffer.from(`${ea.clientId}:${ea.clientSecret}`).toString("base64");
  const tokenRes = await fetch(X_TOKEN, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${basic}`,
    },
    body,
  });
  if (!tokenRes.ok) {
    console.error("[ea] x token", await tokenRes.text());
    throw new HttpError(400, "X authorization failed");
  }
  const tokenJson = (await tokenRes.json()) as {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
  };

  const meRes = await fetch(`${X_ME}?user.fields=public_metrics,verified`, {
    headers: { Authorization: `Bearer ${tokenJson.access_token}` },
  });
  if (!meRes.ok) throw new HttpError(400, "Could not load X profile");
  const me = (await meRes.json()) as {
    data?: { id: string; username: string; public_metrics?: { followers_count?: number } };
  };
  const profile = me.data;
  if (!profile?.id) throw new HttpError(400, "X profile missing");

  const followers = profile.public_metrics?.followers_count ?? 0;
  if (followers < EA_MIN_FOLLOWERS) {
    throw new HttpError(403, `X account needs at least ${EA_MIN_FOLLOWERS} followers`);
  }

  const expiresAt = tokenJson.expires_in
    ? new Date(Date.now() + tokenJson.expires_in * 1000).toISOString()
    : null;

  const upsert = await supabase.from("ea_oauth_tokens").upsert(
    {
      user_id: userId,
      x_user_id: profile.id,
      x_username: profile.username,
      x_followers: followers,
      access_token: tokenJson.access_token,
      refresh_token: tokenJson.refresh_token ?? null,
      expires_at: expiresAt,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  if (upsert.error) throwDb(upsert.error, "save ea oauth");

  return {
    userId,
    xUserId: profile.id,
    xUsername: profile.username,
    followers,
  };
}