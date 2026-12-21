import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";

process.env.PORT ??= "3000";
process.env.FRONTEND_ORIGIN ??= "https://raidhive.xyz";
process.env.HELIUS_API_KEY ??= "test-helius-key";
process.env.REVENUE_WALLET_ADDRESS ??= "11111111111111111111111111111111";
process.env.OPENAI_API_KEY ??= "sk-test-openai-key";
process.env.TELEGRAM_BOT_TOKEN ??= "123456:test-telegram-token";
process.env.TELEGRAM_CHANNEL_ID ??= "-1001234567890";
process.env.SUPABASE_URL ??= "https://example.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "test-service-role-key";
process.env.SOLANA_RPC_URL ??= "https://api.mainnet-beta.solana.com";
process.env.OFFICIAL_X_USERNAME ??= "raidhive";
process.env.ADMIN_WALLETS ??= "11111111111111111111111111111111";
process.env.ESCROW_WALLET_ADDRESS ??= "11111111111111111111111111111111";

const {
  assertUniqueXUserIdForCherry,
  bioContainsCode,
  cherryPostAuthorMatches,
  clearCherryWalletOnlyEligibilityNotes,
  CHERRY_X_REQUIREMENTS,
  cherryXReviewPublic,
  generateBioCode,
  isBioCodeExpired,
  parseXProfileLink,
} = await import("../services/cherryXProfile.js");
const { mainSiteMinFollowers, MAIN_SITE_MIN_ACCOUNT_AGE_DAYS, MAIN_SITE_MIN_PUBLIC_POSTS } = await import(
  "../services/xEligibilityEvaluator.js"
);
const { ELIGIBILITY_X_COOLDOWN_DAYS } = await import("../lib/eligibilityPolicy.js");

function mockSupabase(opts: {
  cherryConflict?: boolean;
  mainSiteConflict?: boolean;
  eaConflict?: boolean;
}): SupabaseClient {
  return {
    from(table: string) {
      const chain = {
        select: () => chain,
        eq: () => chain,
        neq: () => chain,
        is: () => chain,
        ilike: () => chain,
        maybeSingle: async () => {
          if (table === "cherry_x_profile_reviews") {
            return { data: opts.cherryConflict ? { profile_id: "other-cherry" } : null, error: null };
          }
          if (table === "profiles") {
            return { data: opts.mainSiteConflict ? { id: "main-site-user" } : null, error: null };
          }
          if (table === "ea_oauth_tokens") {
            return { data: opts.eaConflict ? { user_id: "ea-user" } : null, error: null };
          }
          return { data: null, error: null };
        },
      };
      return chain;
    },
  } as unknown as SupabaseClient;
}

describe("Cherry bio-code X verification & main-site parity", () => {
  it("accepts x.com and twitter.com profile links, with or without www, and normalizes", () => {
    assert.deepEqual(parseXProfileLink("https://x.com/Alice_Sol"), { handle: "alice_sol", url: "https://x.com/alice_sol" });
    assert.deepEqual(parseXProfileLink("https://www.twitter.com/Bob123/?s=21"), { handle: "bob123", url: "https://x.com/bob123" });
    assert.deepEqual(parseXProfileLink("x.com/Carol_99/"), { handle: "carol_99", url: "https://x.com/carol_99" });
  });

  it("rejects post URLs, other sites, http and invalid handles", () => {
    for (const bad of [
      "",
      "http://x.com/alice",
      "https://x.com/alice/status/1234567890",
      "https://x.com/home",
      "https://t.me/alice",
      "https://x.com/too_long_handle_12345",
      "@alice",
    ]) {
      assert.throws(() => parseXProfileLink(bad), { status: 400 }, `expected 400 for ${bad}`);
    }
  });

  it("generates one-time RH- bio codes and checks presence case-insensitively", () => {
    const code = generateBioCode();
    assert.match(code, /^RH-[A-Z0-9]{8}$/);
    assert.equal(bioContainsCode(`Crypto trader | ${code} | Solana`, code), true);
    assert.equal(bioContainsCode(`bio with ${code.toLowerCase()}`, code), true);
    assert.equal(bioContainsCode("Just a regular bio", code), false);
    assert.equal(isBioCodeExpired(new Date(Date.now() + 60_000).toISOString()), false);
    assert.equal(isBioCodeExpired(new Date(Date.now() - 1000).toISOString()), true);
  });

  it("matches main-site X requirements and cooldown constants", () => {
    assert.equal(MAIN_SITE_MIN_ACCOUNT_AGE_DAYS, 90);
    assert.equal(MAIN_SITE_MIN_PUBLIC_POSTS, 15);
    assert.equal(mainSiteMinFollowers("none"), 150);
    assert.equal(mainSiteMinFollowers("blue"), 100);
    assert.equal(mainSiteMinFollowers("gold"), 100);
    assert.equal(mainSiteMinFollowers("grey"), 100);
    assert.equal(ELIGIBILITY_X_COOLDOWN_DAYS, 10);
    const ids = CHERRY_X_REQUIREMENTS.map((r) => r.id);
    assert.deepEqual(ids, ["account_age", "reach", "posts", "activity", "wallet"]);
  });

  it("public status: pending shows bio code & unlocked; rejected is unlocked (main-site recheck); approved is locked with xUserId", () => {
    const base = {
      profile_id: "p1",
      x_handle: "alice",
      x_profile_url: "https://x.com/alice",
      x_user_id: null as string | null,
      bio_code: "RH-4K9M2X7P",
      bio_code_issued_at: "2026-12-18T12:00:00Z",
      bio_code_expires_at: "2026-12-19T12:00:00Z",
      bio_verified_at: null as string | null,
      submitted_at: "2026-12-18T12:00:00Z",
      reviewed_at: null as string | null,
      reviewed_by: null as string | null,
      reject_reason_code: null as string | null,
      reject_reason: null as string | null,
      x_followers: null as number | null,
      x_badge_type: null as string | null,
      updated_at: "2026-12-18T12:00:00Z",
    };

    const pending = cherryXReviewPublic({ ...base, status: "pending" });
    assert.equal(pending.status, "pending");
    assert.equal(pending.locked, false);
    assert.equal(pending.bioCode, "RH-4K9M2X7P");

    const rejected = cherryXReviewPublic({
      ...base,
      status: "rejected",
      reject_reason_code: "not_enough_followers",
      reject_reason: "Grow to 150 followers (30 to go), then re-check.",
    });
    assert.equal(rejected.status, "rejected");
    assert.equal(rejected.locked, false);
    assert.match(rejected.rejectReason ?? "", /150 followers/);

    const approved = cherryXReviewPublic({
      ...base,
      status: "approved",
      x_user_id: "1234567890",
      bio_verified_at: "2026-12-18T12:05:00Z",
      x_followers: 420,
      x_badge_type: "blue",
    });
    assert.equal(approved.status, "approved");
    assert.equal(approved.locked, true);
    assert.equal(approved.xUserId, "1234567890");
    assert.equal(approved.bioCode, null);
    assert.equal(approved.followers, 420);
  });

  it("binds a proof post to the claimed numeric X user id", () => {
    assert.equal(cherryPostAuthorMatches("123", "123"), true);
    assert.equal(cherryPostAuthorMatches("999", "123"), false);
    assert.equal(cherryPostAuthorMatches(null, "123"), false);
    assert.equal(cherryPostAuthorMatches("", "123"), false);
  });

  it("clears wallet-only eligibility markers when an X link is unlocked", () => {
    const cleared = clearCherryWalletOnlyEligibilityNotes({
      eligibilityStatus: "pending_wallet",
      xEligibilityPassedAt: "2026-12-18T12:00:00Z",
      walletCompletedAt: "2026-12-18T12:01:00Z",
      eligibilityChecklist: [],
    });
    assert.equal(cleared["eligibilityStatus"], "failed");
    assert.equal(cleared["xEligibilityPassedAt"], undefined);
    assert.equal(cleared["walletCompletedAt"], undefined);
    assert.deepEqual(cleared["eligibilityChecklist"], []);
  });

  it("refuses duplicate numeric X user ID across Cherry accounts and existing main-site accounts (no auto-merge)", async () => {
    await assert.doesNotReject(() => assertUniqueXUserIdForCherry(mockSupabase({}), "p1", "99999", "alice"));
    await assert.rejects(
      () => assertUniqueXUserIdForCherry(mockSupabase({ cherryConflict: true }), "p1", "99999", "alice"),
      { status: 409 },
    );
    await assert.rejects(
      () => assertUniqueXUserIdForCherry(mockSupabase({ mainSiteConflict: true }), "p1", "99999", "alice"),
      { status: 409 },
    );
    await assert.rejects(
      () => assertUniqueXUserIdForCherry(mockSupabase({ eaConflict: true }), "p1", "99999", "alice"),
      { status: 409 },
    );
  });


});
