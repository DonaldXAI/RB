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

const { syncCherryRaidHiveVerified, isCherryProfile, cherryVerifiedOutcome } = await import("../services/cherryEligibility.js");
const { supabase } = await import("../config.js");

type Call = { table: string; op: string; payload?: unknown; filters: string[] };

/** Minimal in-memory stand-in for the supabase query builder used by syncCherryRaidHiveVerified. */
function fakeDb(profile: Record<string, unknown> | null) {
  const calls: Call[] = [];
  const client = {
    from(table: string) {
      const call: Call = { table, op: "select", filters: [] };
      calls.push(call);
      const q: Record<string, unknown> = {};
      q["select"] = () => q;
      q["eq"] = (col: string, v: unknown) => { call.filters.push(`eq:${col}=${String(v)}`); return q; };
      q["not"] = (col: string, op: string, v: unknown) => { call.filters.push(`not:${col}.${op}.${String(v)}`); return q; };
      q["update"] = (payload: Record<string, unknown>) => { call.op = "update"; call.payload = payload; return q; };
      q["maybeSingle"] = async () => {
        if (call.op === "update") {
          const payload = call.payload as Record<string, unknown>;
          return { data: { verification_status: payload["verification_status"], is_crypto_verified: payload["is_crypto_verified"] }, error: null };
        }
        return { data: profile, error: null };
      };
      return q;
    },
  };
  return { client: client as unknown as typeof supabase, calls };
}

describe("Cherry pass sets RaidHive Verified", () => {
  it("automatic pass alone is verification pending, scoped to Cherry accounts", async () => {
    const db = fakeDb({ cherry_id: "cherry-1", ai_verification_notes: { keep: 1 } });
    const out = await syncCherryRaidHiveVerified(db.client, "p1", true, "2026-12-18T10:00:00.000Z");
    const update = db.calls.find((c) => c.op === "update");
    assert.ok(update);
    const payload = update.payload as Record<string, unknown>;
    assert.equal(payload["verification_status"], "pending");
    assert.equal(payload["is_crypto_verified"], false);
    const notes = payload["ai_verification_notes"] as Record<string, unknown>;
    assert.equal("walletCompletedAt" in notes, false);
    assert.equal(notes["keep"], 1);
    assert.ok(update.filters.includes("not:cherry_id.is.null"));
    assert.deepEqual(out, { verification_status: "pending", is_crypto_verified: false, raidHiveVerified: false });
  });

  it("a later failed check clears verified, like a failed X re-check", async () => {
    const db = fakeDb({ cherry_id: "cherry-1", ai_verification_notes: { walletCompletedAt: "2026-12-01T00:00:00.000Z" } });
    const out = await syncCherryRaidHiveVerified(db.client, "p1", false, "2026-12-18T10:00:00.000Z");
    const payload = db.calls.find((c) => c.op === "update")?.payload as Record<string, unknown>;
    assert.equal(payload["verification_status"], "rejected");
    assert.equal(payload["is_crypto_verified"], false);
    assert.equal((payload["ai_verification_notes"] as Record<string, unknown>)["walletCompletedAt"], "2026-12-01T00:00:00.000Z");
    assert.equal(out.raidHiveVerified, false);
  });

  it("refuses to write an X-only profile", async () => {
    const db = fakeDb({ cherry_id: null, ai_verification_notes: {} });
    await assert.rejects(() => syncCherryRaidHiveVerified(db.client, "p2", true, null));
    assert.equal(db.calls.some((c) => c.op === "update"), false);
  });

  it("automatic pass AND approved manual X review writes verified", async () => {
    const db = fakeDb({ cherry_id: "cherry-1", ai_verification_notes: {} });
    const out = await syncCherryRaidHiveVerified(db.client, "p1", true, "2026-12-18T10:00:00.000Z", { autoChecked: true, xStatus: "approved" });
    const payload = db.calls.find((c) => c.op === "update")?.payload as Record<string, unknown>;
    assert.equal(payload["verification_status"], "verified");
    assert.equal(payload["is_crypto_verified"], true);
    assert.equal(out.raidHiveVerified, true);
  });

  it("rejected manual X review is not verified", async () => {
    const db = fakeDb({ cherry_id: "cherry-1", ai_verification_notes: {} });
    await syncCherryRaidHiveVerified(db.client, "p1", true, "2026-12-18T10:00:00.000Z", { autoChecked: true, xStatus: "rejected" });
    const payload = db.calls.find((c) => c.op === "update")?.payload as Record<string, unknown>;
    assert.equal(payload["verification_status"], "rejected");
    assert.equal(payload["is_crypto_verified"], false);
  });

  it("outcome table", () => {
    assert.equal(cherryVerifiedOutcome(true, { autoChecked: true, xStatus: "approved" }), "verified");
    assert.equal(cherryVerifiedOutcome(true, { autoChecked: true, xStatus: "pending" }), "pending");
    assert.equal(cherryVerifiedOutcome(false, { autoChecked: false, xStatus: "approved" }), "pending");
    assert.equal(cherryVerifiedOutcome(false, { autoChecked: true, xStatus: "approved" }), "rejected");
    assert.equal(cherryVerifiedOutcome(false, { autoChecked: false, xStatus: "none" }), null);
  });

  it("isCherryProfile only accepts a non-empty cherry id", () => {
    assert.equal(isCherryProfile("abc"), true);
    assert.equal(isCherryProfile(""), false);
    assert.equal(isCherryProfile(null), false);
    assert.equal(isCherryProfile(undefined), false);
  });
});
