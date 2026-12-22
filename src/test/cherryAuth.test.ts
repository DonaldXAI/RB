import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { describe, it, before } from "node:test";
import * as jose from "jose";
import { LaunchTokenError, verifyLaunchToken } from "@cherrydotfun/miniapp-sdk";

const APP_ID = "1551a6fe-7db1-48bc-99cf-e97749eef78e";
const ISSUER = "https://chat.cherry.fun";
const WALLET = "1t7Yeg2cc5Mgk5HgahmmDaXxTxx1DPywUfcHh4MoE5F";

function installTestEnv(): void {
  const defaults: Record<string, string> = {
    PORT: "4000",
    NODE_ENV: "test",
    FRONTEND_ORIGIN: "http://localhost:3000",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    HELIUS_API_KEY: "test-helius-key",
    ESCROW_WALLET_ADDRESS: WALLET,
    REVENUE_WALLET_ADDRESS: WALLET,
    USDC_MINT_ADDRESS: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    OFFICIAL_X_USERNAME: "RaidHiveXYZ",
    OPENAI_API_KEY: "sk-test-openai-key-for-unit-tests",
    TELEGRAM_BOT_TOKEN: "000000000:TEST_TELEGRAM_BOT_TOKEN_VALUE",
    TELEGRAM_CHANNEL_ID: "-1001234567890",
    CHERRY_APP_ID: APP_ID,
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (!process.env[key]) process.env[key] = value;
  }
}

installTestEnv();

type KeyMaterial = {
  privateKey: jose.KeyLike;
  jwks: jose.JSONWebKeySet;
};

async function makeKeys(): Promise<KeyMaterial> {
  const { publicKey, privateKey } = await jose.generateKeyPair("RS256", { extractable: true });
  const jwk = await jose.exportJWK(publicKey);
  jwk.kid = "test-kid";
  jwk.alg = "RS256";
  jwk.use = "sig";
  return { privateKey, jwks: { keys: [jwk] } };
}

async function signLaunchToken(
  privateKey: jose.KeyLike,
  claims: Record<string, unknown> = {},
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const { aud, sub, iss: _iss, ...rest } = claims;
  const builder = new jose.SignJWT({
    app_id: APP_ID,
    room_id: "room-1",
    origin: "https://www.raidhive.xyz",
    user: { display_name: "Tester", avatar_url: "" },
    room: { title: "Test", member_count: 1 },
    jti: randomUUID(),
    ...rest,
  })
    .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
    .setIssuer(ISSUER)
    .setSubject(typeof sub === "string" ? sub : WALLET)
    .setIssuedAt(now)
    .setExpirationTime(now + 300);

  if (aud !== null) {
    builder.setAudience(typeof aud === "string" ? aud : APP_ID);
  }

  return builder.sign(privateKey);
}

describe("Cherry launch token verification", () => {
  let keys: KeyMaterial;

  before(async () => {
    keys = await makeKeys();
  });

  it("accepts a valid token", async () => {
    const token = await signLaunchToken(keys.privateKey, {
      cherry_id: "person-1",
      sub: WALLET,
    });
    const claims = await verifyLaunchToken(token, { appId: APP_ID, jwks: keys.jwks });
    assert.equal(claims.cherry_id ?? claims.sub, "person-1");
    assert.equal(claims.sub, WALLET);
  });

  it("rejects expired tokens", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await new jose.SignJWT({
      app_id: APP_ID,
      room_id: "room-1",
      origin: "https://www.raidhive.xyz",
      user: { display_name: "Tester", avatar_url: "" },
      room: { title: "Test", member_count: 1 },
      jti: randomUUID(),
      cherry_id: "person-1",
    })
      .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
      .setIssuer(ISSUER)
      .setAudience(APP_ID)
      .setSubject(WALLET)
      .setIssuedAt(now - 600)
      .setExpirationTime(now - 120)
      .sign(keys.privateKey);

    await assert.rejects(
      () => verifyLaunchToken(token, { appId: APP_ID, jwks: keys.jwks, clockTolerance: 0 }),
      (err: unknown) => err instanceof LaunchTokenError && err.code === "TOKEN_EXPIRED",
    );
  });

  it("rejects wrong app id", async () => {
    const token = await signLaunchToken(keys.privateKey, {
      app_id: "00000000-0000-4000-8000-000000000099",
      aud: "00000000-0000-4000-8000-000000000099",
      cherry_id: "person-1",
    });
    await assert.rejects(
      () => verifyLaunchToken(token, { appId: APP_ID, jwks: keys.jwks }),
      (err: unknown) =>
        err instanceof LaunchTokenError &&
        (err.code === "APP_ID_MISMATCH" || err.code === "AUDIENCE_MISMATCH"),
    );
  });

  it("rejects wrong issuer", async () => {
    const now = Math.floor(Date.now() / 1000);
    const token = await new jose.SignJWT({
      app_id: APP_ID,
      room_id: "room-1",
      origin: "https://www.raidhive.xyz",
      user: { display_name: "Tester", avatar_url: "" },
      room: { title: "Test", member_count: 1 },
      jti: randomUUID(),
      cherry_id: "person-1",
    })
      .setProtectedHeader({ alg: "RS256", kid: "test-kid" })
      .setIssuer("https://evil.example")
      .setAudience(APP_ID)
      .setSubject(WALLET)
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(keys.privateKey);

    await assert.rejects(
      () => verifyLaunchToken(token, { appId: APP_ID, jwks: keys.jwks }),
      (err: unknown) => err instanceof LaunchTokenError && err.code === "ISSUER_MISMATCH",
    );
  });

  it("rejects bad signature", async () => {
    const other = await makeKeys();
    const token = await signLaunchToken(other.privateKey, { cherry_id: "person-1" });
    await assert.rejects(
      () => verifyLaunchToken(token, { appId: APP_ID, jwks: keys.jwks }),
      (err: unknown) => err instanceof LaunchTokenError && err.code === "SIGNATURE_INVALID",
    );
  });

  it("maps JWKS down to JWKS_UNAVAILABLE", async () => {
    const token = await signLaunchToken(keys.privateKey, { cherry_id: "person-1" });
    await assert.rejects(
      () =>
        verifyLaunchToken(token, {
          appId: APP_ID,
          jwksUrl: "https://127.0.0.1:1/.well-known/jwks.json",
        }),
      (err: unknown) => err instanceof LaunchTokenError && err.code === "JWKS_UNAVAILABLE",
    );
  });
});

describe("Cherry auth exchange (Part B response shape)", () => {
  let keys: KeyMaterial;
  let exchangeCherryLaunchToken: typeof import("../services/cherryAuth.js").exchangeCherryLaunchToken;
  let cherryIdentityKey: typeof import("../services/cherryAuth.js").cherryIdentityKey;
  let cherryAuthEmail: typeof import("../services/cherryAuth.js").cherryAuthEmail;
  let HttpError: typeof import("../config.js").HttpError;

  before(async () => {
    keys = await makeKeys();
    const auth = await import("../services/cherryAuth.js");
    const cfg = await import("../config.js");
    exchangeCherryLaunchToken = auth.exchangeCherryLaunchToken;
    cherryIdentityKey = auth.cherryIdentityKey;
    cherryAuthEmail = auth.cherryAuthEmail;
    HttpError = cfg.HttpError;
  });

  it("keys identity by cherry_id ?? sub", () => {
    assert.equal(cherryIdentityKey({ cherry_id: "p1", sub: WALLET }), "p1");
    assert.equal(cherryIdentityKey({ sub: WALLET }), WALLET);
  });

  function buildMockSupabase(opts: {
    profileId: string;
    profiles: Map<string, Record<string, unknown>>;
    authUsers: Map<string, string>;
    emailByUserId: Map<string, string>;
    counters: {
      createUserCalls: number;
      profileInserts: number;
      sharedVerifyOtpCalls: number;
      generateLinkCalls?: number;
      generateLinkCreatedUsers?: number;
      deleteUserCalls?: number;
    };
    /** Optional app_metadata by user id (defaults to Cherry-provisioned). */
    appMetaByUserId?: Map<string, Record<string, unknown>>;
  }) {
    const { profileId, profiles, authUsers, emailByUserId, counters } = opts;
    const appMetaByUserId =
      opts.appMetaByUserId ??
      new Map<string, Record<string, unknown>>();
    return {
      from(table: string) {
        assert.equal(table, "profiles");
        const state: {
          filters: Record<string, unknown>;
          action: "select" | "insert" | "update";
          payload?: Record<string, unknown>;
        } = { filters: {}, action: "select" };

        const api = {
          select(_cols: string) {
            if (state.action !== "insert" && state.action !== "update") {
              state.action = "select";
            }
            return api;
          },
          insert(payload: Record<string, unknown>) {
            state.action = "insert";
            state.payload = payload;
            return api;
          },
          update(payload: Record<string, unknown>) {
            state.action = "update";
            state.payload = payload;
            return api;
          },
          eq(col: string, value: unknown) {
            state.filters[col] = value;
            return api;
          },
          neq(col: string, value: unknown) {
            state.filters[`neq:${col}`] = value;
            return api;
          },
          is(_col: string, _value: null) {
            return api;
          },
          async maybeSingle() {
            if (state.action === "insert") {
              counters.profileInserts += 1;
              const id = String(state.payload?.id);
              const row: Record<string, unknown> = {
                id,
                cherry_id: state.payload?.cherry_id ?? null,
                wallet_address: null,
                x_username: null,
                is_banned: false,
                ...state.payload,
              };
              profiles.set(id, row);
              return { data: row, error: null };
            }
            if (state.action === "update") {
              const id = state.filters.id as string | undefined;
              const row = (id && profiles.get(id)) || null;
              if (!row) return { data: null, error: null };
              if (
                state.filters.cherry_id !== undefined &&
                row.cherry_id !== state.filters.cherry_id
              ) {
                return { data: null, error: null };
              }
              Object.assign(row, state.payload);
              return { data: row, error: null };
            }
            if (state.filters.cherry_id) {
              const row =
                [...profiles.values()].find((p) => p.cherry_id === state.filters.cherry_id) ?? null;
              return { data: row, error: null };
            }
            if (state.filters.wallet_address) {
              const row =
                [...profiles.values()].find(
                  (p) => p.wallet_address === state.filters.wallet_address,
                ) ?? null;
              return { data: row, error: null };
            }
            if (state.filters.id) {
              return { data: profiles.get(String(state.filters.id)) ?? null, error: null };
            }
            return { data: null, error: null };
          },
        };
        return api;
      },
      auth: {
        admin: {
          async generateLink({ email }: { email: string }) {
            counters.generateLinkCalls = (counters.generateLinkCalls ?? 0) + 1;
            let id = authUsers.get(email);
            // Live GoTrue creates a missing user for admin magiclink. The old mock
            // returned "User not found", which hid the first-sign-in 409.
            if (!id) {
              id = randomUUID();
              authUsers.set(email, id);
              emailByUserId.set(id, email);
              appMetaByUserId.set(id, { provider: "email", providers: ["email"] });
              counters.generateLinkCreatedUsers = (counters.generateLinkCreatedUsers ?? 0) + 1;
            }
            return {
              data: {
                user: { id },
                properties: { hashed_token: "hash-token" },
              },
              error: null,
            };
          },
          async listUsers(params?: { page?: number; perPage?: number }) {
            const page = params?.page ?? 1;
            const perPage = params?.perPage ?? 50;
            const users = [...emailByUserId.entries()].map(([id, email]) => ({
              id,
              email,
              app_metadata:
                appMetaByUserId.get(id) ?? { provider: "cherry", providers: ["cherry"] },
            }));
            const start = (page - 1) * perPage;
            return {
              data: { users: users.slice(start, start + perPage) },
              error: null,
            };
          },
          async createUser(attrs: {
            email: string;
            app_metadata?: Record<string, unknown>;
          }) {
            counters.createUserCalls += 1;
            if (authUsers.has(attrs.email)) {
              return {
                data: { user: null },
                error: { message: "already registered", status: 422 },
              };
            }
            authUsers.set(attrs.email, profileId);
            emailByUserId.set(profileId, attrs.email);
            appMetaByUserId.set(
              profileId,
              attrs.app_metadata ?? { provider: "cherry", providers: ["cherry"] },
            );
            return { data: { user: { id: profileId } }, error: null };
          },
          async getUserById(id: string) {
            const email = emailByUserId.get(id);
            if (!email) return { data: { user: null }, error: { message: "not found" } };
            const app_metadata =
              appMetaByUserId.get(id) ?? { provider: "cherry", providers: ["cherry"] };
            return { data: { user: { id, email, app_metadata } }, error: null };
          },
          async updateUserById(
            id: string,
            attrs: { app_metadata?: Record<string, unknown> },
          ) {
            const email = emailByUserId.get(id);
            if (!email) return { data: { user: null }, error: { message: "not found" } };
            if (attrs.app_metadata) appMetaByUserId.set(id, attrs.app_metadata);
            return {
              data: {
                user: {
                  id,
                  email,
                  app_metadata:
                    appMetaByUserId.get(id) ?? { provider: "cherry", providers: ["cherry"] },
                },
              },
              error: null,
            };
          },
          async deleteUser(id: string) {
            counters.deleteUserCalls = (counters.deleteUserCalls ?? 0) + 1;
            const email = emailByUserId.get(id);
            if (email) authUsers.delete(email);
            emailByUserId.delete(id);
            appMetaByUserId.delete(id);
            profiles.delete(id);
            return { data: { user: { id } }, error: null };
          },
        },
        async verifyOtp() {
          counters.sharedVerifyOtpCalls += 1;
          throw new Error("shared service client must not call verifyOtp");
        },
      },
    };
  }

  function ephemeralSessionClient() {
    return {
      auth: {
        async verifyOtp() {
          return {
            data: {
              session: {
                access_token: "access-aaa",
                refresh_token: "refresh-bbb",
                expires_at: 1_900_000_000,
                expires_in: 3600,
              },
            },
            error: null,
          };
        },
      },
    };
  }

  it("returns the exact Part B session shape; same person → same profile", async () => {
    const profileId = randomUUID();
    const cherryKey = "stable-person-42";
    const counters = { createUserCalls: 0, profileInserts: 0, sharedVerifyOtpCalls: 0 };
    const profiles = new Map<string, Record<string, unknown>>();
    const authUsers = new Map<string, string>();
    const emailByUserId = new Map<string, string>();
    const supabase = buildMockSupabase({
      profileId,
      profiles,
      authUsers,
      emailByUserId,
      counters,
    });

    const token = await signLaunchToken(keys.privateKey, {
      cherry_id: cherryKey,
      sub: WALLET,
      payment_wallet: WALLET,
    });

    const first = await exchangeCherryLaunchToken(token, {
      supabase: supabase as never,
      appId: APP_ID,
      verifyOptions: { jwks: keys.jwks },
      createSessionClient: () => ephemeralSessionClient() as never,
      fetchCherryCreatedAt: async () => ({ ok: false, createdAt: null }),
    });

    assert.deepEqual(Object.keys(first).sort(), ["ok", "profileId", "session", "xLinked"].sort());
    assert.equal(first.ok, true);
    assert.equal(first.profileId, profileId);
    assert.equal(first.xLinked, false);
    assert.deepEqual(Object.keys(first.session).sort(), [
      "access_token",
      "expires_at",
      "refresh_token",
    ]);
    assert.equal(first.session.access_token, "access-aaa");
    assert.equal(first.session.refresh_token, "refresh-bbb");
    assert.equal(first.session.expires_at, 1_900_000_000);
    assert.equal(counters.sharedVerifyOtpCalls, 0);

    const second = await exchangeCherryLaunchToken(token, {
      supabase: supabase as never,
      appId: APP_ID,
      verifyOptions: { jwks: keys.jwks },
      createSessionClient: () => ephemeralSessionClient() as never,
      fetchCherryCreatedAt: async () => ({ ok: false, createdAt: null }),
    });

    assert.equal(second.profileId, first.profileId);
    assert.equal(counters.createUserCalls, 1);
    assert.equal(counters.profileInserts, 1);
    assert.equal(counters.generateLinkCreatedUsers ?? 0, 0);
  });

  it("does not 409 on first sign-in when magic-link lookup would create the user", async () => {
    const profileId = randomUUID();
    const cherryKey = "stable-person-first-login";
    const counters = {
      createUserCalls: 0,
      profileInserts: 0,
      sharedVerifyOtpCalls: 0,
      generateLinkCalls: 0,
      generateLinkCreatedUsers: 0,
    };
    const profiles = new Map<string, Record<string, unknown>>();
    const authUsers = new Map<string, string>();
    const emailByUserId = new Map<string, string>();
    const supabase = buildMockSupabase({
      profileId,
      profiles,
      authUsers,
      emailByUserId,
      counters,
    });
    const token = await signLaunchToken(keys.privateKey, {
      cherry_id: cherryKey,
      sub: WALLET,
    });

    const result = await exchangeCherryLaunchToken(token, {
      supabase: supabase as never,
      appId: APP_ID,
      verifyOptions: { jwks: keys.jwks },
      createSessionClient: () => ephemeralSessionClient() as never,
      fetchCherryCreatedAt: async () => ({ ok: false, createdAt: null }),
    });

    assert.equal(result.ok, true);
    assert.equal(result.profileId, profileId);
    assert.equal(counters.createUserCalls, 1);
    assert.equal(counters.generateLinkCreatedUsers, 0);
    assert.equal(counters.generateLinkCalls, 1);
    assert.equal(authUsers.get(cherryAuthEmail(cherryKey)), profileId);
  });

  it("recovers an unused non-Cherry orphan on the synthetic email", async () => {
    const orphanId = randomUUID();
    const profileId = randomUUID();
    const cherryKey = "stable-person-orphan";
    const email = cherryAuthEmail(cherryKey);
    const counters = {
      createUserCalls: 0,
      profileInserts: 0,
      sharedVerifyOtpCalls: 0,
      generateLinkCreatedUsers: 0,
      deleteUserCalls: 0,
    };
    const profiles = new Map<string, Record<string, unknown>>([
      [
        orphanId,
        {
          id: orphanId,
          cherry_id: null,
          wallet_address: null,
          x_username: null,
          is_banned: false,
        },
      ],
    ]);
    const authUsers = new Map<string, string>([[email, orphanId]]);
    const emailByUserId = new Map<string, string>([[orphanId, email]]);
    const appMetaByUserId = new Map<string, Record<string, unknown>>([
      [orphanId, { provider: "email", providers: ["email"] }],
    ]);
    const supabase = buildMockSupabase({
      profileId,
      profiles,
      authUsers,
      emailByUserId,
      counters,
      appMetaByUserId,
    });
    const token = await signLaunchToken(keys.privateKey, {
      cherry_id: cherryKey,
      sub: WALLET,
    });

    const result = await exchangeCherryLaunchToken(token, {
      supabase: supabase as never,
      appId: APP_ID,
      verifyOptions: { jwks: keys.jwks },
      createSessionClient: () => ephemeralSessionClient() as never,
      fetchCherryCreatedAt: async () => ({ ok: false, createdAt: null }),
    });

    assert.equal(result.ok, true);
    assert.equal(result.profileId, profileId);
    assert.equal(counters.deleteUserCalls, 1);
    assert.equal(counters.createUserCalls, 1);
    assert.equal(counters.generateLinkCreatedUsers, 0);
    assert.equal(authUsers.has(email), true);
    assert.equal(authUsers.get(email), profileId);
    assert.equal(emailByUserId.has(orphanId), false);
    assert.equal(profiles.has(orphanId), false);
  });

  it("does not adopt a non-Cherry user on a different mailbox", async () => {
    const otherId = randomUUID();
    const profileId = randomUUID();
    const cherryKey = "stable-person-other-mailbox";
    const otherEmail = "person@example.com";
    const counters = {
      createUserCalls: 0,
      profileInserts: 0,
      sharedVerifyOtpCalls: 0,
      deleteUserCalls: 0,
    };
    const profiles = new Map<string, Record<string, unknown>>([
      [
        otherId,
        {
          id: otherId,
          cherry_id: null,
          wallet_address: null,
          x_username: "other",
          is_banned: false,
        },
      ],
    ]);
    const authUsers = new Map<string, string>([[otherEmail, otherId]]);
    const emailByUserId = new Map<string, string>([[otherId, otherEmail]]);
    const appMetaByUserId = new Map<string, Record<string, unknown>>([
      [otherId, { provider: "email", providers: ["email"] }],
    ]);
    const supabase = buildMockSupabase({
      profileId,
      profiles,
      authUsers,
      emailByUserId,
      counters,
      appMetaByUserId,
    });
    const token = await signLaunchToken(keys.privateKey, {
      cherry_id: cherryKey,
      sub: WALLET,
    });

    const result = await exchangeCherryLaunchToken(token, {
      supabase: supabase as never,
      appId: APP_ID,
      verifyOptions: { jwks: keys.jwks },
      createSessionClient: () => ephemeralSessionClient() as never,
      fetchCherryCreatedAt: async () => ({ ok: false, createdAt: null }),
    });

    assert.equal(result.ok, true);
    assert.equal(result.profileId, profileId);
    assert.equal(counters.createUserCalls, 1);
    assert.equal(counters.deleteUserCalls ?? 0, 0);
    assert.equal(authUsers.get(otherEmail), otherId);
    assert.equal(emailByUserId.get(otherId), otherEmail);
    assert.deepEqual(appMetaByUserId.get(otherId), { provider: "email", providers: ["email"] });
    assert.equal(profiles.get(otherId)?.x_username, "other");
    assert.equal(authUsers.get(cherryAuthEmail(cherryKey)), profileId);
  });

  it("rejects squatted synthetic emails that are not Cherry-provisioned", async () => {
    const squatterId = randomUUID();
    const cherryKey = "stable-person-squat";
    const email = cherryAuthEmail(cherryKey);
    const counters = {
      createUserCalls: 0,
      profileInserts: 0,
      sharedVerifyOtpCalls: 0,
      deleteUserCalls: 0,
    };
    const profiles = new Map<string, Record<string, unknown>>([
      [
        squatterId,
        {
          id: squatterId,
          cherry_id: null,
          wallet_address: null,
          x_username: "squatter",
          is_banned: false,
        },
      ],
    ]);
    const authUsers = new Map<string, string>([[email, squatterId]]);
    const emailByUserId = new Map<string, string>([[squatterId, email]]);
    const appMetaByUserId = new Map<string, Record<string, unknown>>([
      [squatterId, { provider: "email", providers: ["email"] }],
    ]);
    const supabase = buildMockSupabase({
      profileId: randomUUID(),
      profiles,
      authUsers,
      emailByUserId,
      counters,
      appMetaByUserId,
    });
    const token = await signLaunchToken(keys.privateKey, {
      cherry_id: cherryKey,
      sub: WALLET,
    });
    await assert.rejects(
      () =>
        exchangeCherryLaunchToken(token, {
          supabase: supabase as never,
          appId: APP_ID,
          verifyOptions: { jwks: keys.jwks },
          createSessionClient: () => ephemeralSessionClient() as never,
      fetchCherryCreatedAt: async () => ({ ok: false, createdAt: null }),
        }),
      (err: unknown) => err instanceof HttpError && err.status === 409,
    );
    assert.equal(counters.createUserCalls, 0);
    assert.equal(counters.deleteUserCalls ?? 0, 0);
    assert.equal(counters.sharedVerifyOtpCalls, 0);
    assert.equal(authUsers.get(email), squatterId);
  });

  it("blocks banned sub-keyed profiles even when a later cherry_id appears", async () => {
    const victimId = randomUUID();
    const counters = { createUserCalls: 0, profileInserts: 0, sharedVerifyOtpCalls: 0 };
    const profiles = new Map<string, Record<string, unknown>>([
      [
        victimId,
        {
          id: victimId,
          cherry_id: WALLET,
          wallet_address: null,
          x_username: null,
          is_banned: true,
        },
      ],
    ]);
    const supabase = buildMockSupabase({
      profileId: randomUUID(),
      profiles,
      authUsers: new Map(),
      emailByUserId: new Map(),
      counters,
    });
    const token = await signLaunchToken(keys.privateKey, {
      cherry_id: "later-stable-id",
      sub: WALLET,
    });
    await assert.rejects(
      () =>
        exchangeCherryLaunchToken(token, {
          supabase: supabase as never,
          appId: APP_ID,
          verifyOptions: { jwks: keys.jwks },
          createSessionClient: () => ephemeralSessionClient() as never,
      fetchCherryCreatedAt: async () => ({ ok: false, createdAt: null }),
        }),
      (err: unknown) => err instanceof HttpError && err.status === 403,
    );
    assert.equal(counters.createUserCalls, 0);
    assert.equal(profiles.get(victimId)?.cherry_id, WALLET);
  });

  it("does not mint another account when only a transferable wallet matches", async () => {
    // Covers both: wallet linked outside Cherry, and a legacy cherry_id=sub row.
    for (const victimCherryId of ["victim-stable-id", WALLET] as const) {
      const victimId = randomUUID();
      const attackerProfileId = randomUUID();
      const counters = { createUserCalls: 0, profileInserts: 0, sharedVerifyOtpCalls: 0 };
      const profiles = new Map<string, Record<string, unknown>>([
        [
          victimId,
          {
            id: victimId,
            cherry_id: victimCherryId,
            wallet_address: WALLET,
            x_username: "victim",
            is_banned: false,
          },
        ],
      ]);
      const authUsers = new Map<string, string>();
      const emailByUserId = new Map<string, string>();
      if (victimCherryId === WALLET) {
        const email = cherryAuthEmail(WALLET);
        authUsers.set(email, victimId);
        emailByUserId.set(victimId, email);
      }
      const supabase = buildMockSupabase({
        profileId: attackerProfileId,
        profiles,
        authUsers,
        emailByUserId,
        counters,
      });
      const token = await signLaunchToken(keys.privateKey, {
        cherry_id: "attacker-stable-id",
        sub: WALLET,
      });
      await assert.rejects(
        () =>
          exchangeCherryLaunchToken(token, {
            supabase: supabase as never,
            appId: APP_ID,
            verifyOptions: { jwks: keys.jwks },
            createSessionClient: () => ephemeralSessionClient() as never,
      fetchCherryCreatedAt: async () => ({ ok: false, createdAt: null }),
          }),
        (err: unknown) =>
          err instanceof HttpError &&
          err.status === 409 &&
          /already linked/i.test(err.message),
      );
      assert.equal(profiles.get(victimId)?.cherry_id, victimCherryId);
      assert.equal(counters.createUserCalls, 1);
      assert.equal(profiles.get(attackerProfileId)?.cherry_id, "attacker-stable-id");
    }
  });

  it("maps LaunchTokenError codes to HttpError status (JWKS → 503)", async () => {
    const supabase = {
      from() {
        throw new Error("should not hit db");
      },
      auth: { admin: {}, verifyOtp() {} },
    };

    await assert.rejects(
      () =>
        exchangeCherryLaunchToken("not-a-jwt", {
          supabase: supabase as never,
          appId: APP_ID,
          verifyOptions: { jwks: keys.jwks },
        }),
      (err: unknown) => err instanceof HttpError && err.status === 401,
    );

    const token = await signLaunchToken(keys.privateKey, { cherry_id: "x" });
    await assert.rejects(
      () =>
        exchangeCherryLaunchToken(token, {
          supabase: supabase as never,
          appId: APP_ID,
          verifyOptions: { jwksUrl: "https://127.0.0.1:1/jwks.json" },
        }),
      (err: unknown) =>
        err instanceof HttpError &&
        err.status === 503 &&
        (err.details as { code?: string })?.code === "JWKS_UNAVAILABLE",
    );
  });

  it("does not put the raw token into deterministic email", () => {
    const email = cherryAuthEmail("person-secret");
    assert.match(email, /^cherry_[a-f0-9]{40}@users\.raidhive\.internal$/);
    assert.equal(
      email,
      `cherry_${createHash("sha256").update("raidhive:cherry:person-secret").digest("hex").slice(0, 40)}@users.raidhive.internal`,
    );
  });
});

describe("CORS Authorization allow-list", () => {
  it("includes Authorization and no Cherry origins", async () => {
    const { CORS_ALLOWED_HEADERS, PRODUCTION_ORIGINS } = await import("../corsPolicy.js");
    assert.ok(CORS_ALLOWED_HEADERS.includes("Authorization"));
    assert.ok(PRODUCTION_ORIGINS.includes("https://www.raidhive.xyz"));
    assert.ok(!PRODUCTION_ORIGINS.some((o) => o.includes("cherry.fun")));
  });
});
