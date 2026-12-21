import assert from "node:assert/strict";
import { describe, it } from "node:test";

const WALLET_ENV = "1t7Yeg2cc5Mgk5HgahmmDaXxTxx1DPywUfcHh4MoE5F";
const defaults: Record<string, string> = {
  PORT: "4000",
  NODE_ENV: "test",
  FRONTEND_ORIGIN: "http://localhost:3000",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  HELIUS_API_KEY: "test-helius-key",
  ESCROW_WALLET_ADDRESS: WALLET_ENV,
  REVENUE_WALLET_ADDRESS: WALLET_ENV,
  USDC_MINT_ADDRESS: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  OFFICIAL_X_USERNAME: "RaidHiveXYZ",
  OPENAI_API_KEY: "sk-test-openai-key-for-unit-tests",
  TELEGRAM_BOT_TOKEN: "000000000:TEST_TELEGRAM_BOT_TOKEN_VALUE",
  TELEGRAM_CHANNEL_ID: "-1001234567890",
};
for (const [key, value] of Object.entries(defaults)) {
  if (!process.env[key]) process.env[key] = value;
}

const {
  cherryAccountAgeDays,
  createdAtFromCherryProfile,
  evaluateCherryEligibility,
  fetchCherryAccountCreatedAt,
} = await import("../services/cherryEligibility.js");

const WALLET = "1t7Yeg2cc5Mgk5HgahmmDaXxTxx1DPywUfcHh4MoE5F";
const NOW = new Date("2026-12-18T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000).toISOString();

describe("Cherry eligibility rule (90-day Cherry account age + Solana wallet)", () => {
  it("passes at exactly 90 days with a valid wallet", () => {
    const r = evaluateCherryEligibility({ createdAt: daysAgo(90), walletAddress: WALLET, now: NOW });
    assert.equal(r.passed, true);
    assert.equal(r.accountAgeDays, 90);
    assert.deepEqual(r.checklist.map((c) => [c.id, c.passed]), [["cherry_account_age", true], ["wallet", true]]);
  });

  it("fails at 89 days", () => {
    const r = evaluateCherryEligibility({ createdAt: daysAgo(89.5), walletAddress: WALLET, now: NOW });
    assert.equal(r.passed, false);
    assert.equal(r.checklist[0]?.passed, false);
  });

  it("fails when createdAt is missing or invalid", () => {
    assert.equal(evaluateCherryEligibility({ createdAt: null, walletAddress: WALLET, now: NOW }).passed, false);
    assert.equal(evaluateCherryEligibility({ createdAt: "not-a-date", walletAddress: WALLET, now: NOW }).passed, false);
    assert.equal(cherryAccountAgeDays(null, NOW), null);
  });

  it("fails without a valid Solana wallet", () => {
    assert.equal(evaluateCherryEligibility({ createdAt: daysAgo(400), walletAddress: null, now: NOW }).passed, false);
    assert.equal(evaluateCherryEligibility({ createdAt: daysAgo(400), walletAddress: "nope", now: NOW }).passed, false);
  });

  it("has no level or follower requirement in the checklist", () => {
    const r = evaluateCherryEligibility({ createdAt: daysAgo(100), walletAddress: WALLET, now: NOW });
    assert.equal(r.checklist.length, 2);
    assert.equal(r.kind, "cherry");
  });
});

describe("Cherry profile createdAt parsing", () => {
  it("reads plain and data-wrapped profiles", () => {
    assert.deepEqual(createdAtFromCherryProfile({ cherryId: "cid_1", createdAt: "2025-01-01T00:00:00Z" }), {
      ok: true,
      createdAt: "2025-01-01T00:00:00.000Z",
    });
    assert.equal(createdAtFromCherryProfile({ data: { cherryId: "cid_1", createdAt: "2025-01-01T00:00:00Z" } }).createdAt, "2025-01-01T00:00:00.000Z");
  });

  it("treats null createdAt as unknown but a valid read", () => {
    assert.deepEqual(createdAtFromCherryProfile({ cherryId: "cid_1", createdAt: null }), { ok: true, createdAt: null });
  });

  it("rejects a profile for a different cherry id and junk bodies", () => {
    assert.equal(createdAtFromCherryProfile({ cherryId: "cid_2", createdAt: daysAgo(500) }, "cid_1").ok, false);
    assert.equal(createdAtFromCherryProfile("x").ok, false);
    assert.equal(createdAtFromCherryProfile({}).ok, false);
  });

  it("sends the launch token as a bearer header and never throws on failure", async () => {
    let seenAuth = "";
    const okFetch = (async (_url: unknown, init?: RequestInit) => {
      seenAuth = String((init?.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify({ cherryId: "cid_1", createdAt: "2025-01-01T00:00:00Z" }), { status: 200 });
    }) as typeof fetch;
    const r = await fetchCherryAccountCreatedAt("tok", { fetchImpl: okFetch });
    assert.equal(seenAuth, "Bearer tok");
    assert.equal(r.createdAt, "2025-01-01T00:00:00.000Z");

    const badFetch = (async () => {
      throw new Error("network");
    }) as typeof fetch;
    assert.deepEqual(await fetchCherryAccountCreatedAt("tok", { fetchImpl: badFetch }), { ok: false, createdAt: null });
  });
});
