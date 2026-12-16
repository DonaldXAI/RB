import { z } from "zod";
import { config, HttpError, parseBody, supabase, throwDb } from "../config.js";
import { normalizeXUsername, requireProfileWallet } from "../lib/callerAlpha.js";
import { refreshAllCallerRanksDb, refreshCallerStatsDb } from "./callerAnalytics.js";
import { notifyCallerAdmin } from "./callerAdminNotify.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";
import { resolveMcForNewCallerCall } from "./callerPriceTracker.js";
import { getRhiveMintDecimals } from "./rhiveMintMeta.js";
import { bondEscrowCanSign, returnCallerBondToWallet } from "./rhiveBondEscrow.js";
import { verifySplMintCredit } from "./rhiveSplTransfer.js";

const MAX_SUBMITS_PER_DAY = 5;

export function normalizeCallerHandle(raw: string): string {
  return raw.trim().replace(/^@/, "").toLowerCase();
}

const ingestSchema = z
  .object({
    handle: z.string().min(1).max(64),
    platform: z.enum(["x", "telegram"]),
    token_ca: z.string().min(32).max(64),
    post_url: z.string().url().max(500),
    called_at: z.string().datetime().optional(),
    bond_tx_signature: z.string().min(32).max(128),
  })
  .strict();

function assertCallersLive(): void {
  if (!config.callersModuleEnabled) {
    throw new HttpError(503, "Callers module is not enabled — set RHIVE_MINT_ADDRESS and RHIVE_CALLER_BOND_ESCROW_WALLET");
  }
  if (!config.RHIVE_MINT_ADDRESS) throw new HttpError(503, "RHIVE mint is not configured");
  if (!config.RHIVE_CALLER_BOND_ESCROW_WALLET) throw new HttpError(503, "Bond escrow wallet is not configured");
}

function assertPostUrl(platform: "x" | "telegram", url: string): void {
  const lower = url.toLowerCase();
  if (platform === "x" && !lower.includes("x.com/") && !lower.includes("twitter.com/")) {
    throw new HttpError(400, "X posts must use an x.com or twitter.com URL");
  }
  if (platform === "telegram" && !lower.includes("t.me/")) {
    throw new HttpError(400, "Telegram posts must use a t.me URL");
  }
}

async function assertDailySubmitCap(profileId: string): Promise<void> {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  const row = await supabase
    .from("caller_calls")
    .select("id", { count: "exact", head: true })
    .eq("submitted_by_profile_id", profileId)
    .gte("created_at", start.toISOString());
  if (row.error) throwDb(row.error, "caller submit daily count");
  if ((row.count ?? 0) >= MAX_SUBMITS_PER_DAY) {
    throw new HttpError(429, `Max ${MAX_SUBMITS_PER_DAY} call submissions per UTC day`);
  }
}

export async function ingestCallerCall(profileId: string, body: unknown) {
  assertCallersLive();
  const input = parseBody(ingestSchema, body ?? {});
  const handle = normalizeCallerHandle(input.handle);
  const tokenCa = input.token_ca.trim();
  if (!isValidSolanaMint(tokenCa)) throw new HttpError(400, "Invalid Solana token CA");
  assertPostUrl(input.platform, input.post_url);
  await assertDailySubmitCap(profileId);

  const wallet = await requireProfileWallet(profileId);
  const mint = config.RHIVE_MINT_ADDRESS!;
  const decimals = await getRhiveMintDecimals(mint);
  const bondCheck = await verifySplMintCredit({
    txSignature: input.bond_tx_signature,
    mint,
    destinationWallet: config.RHIVE_CALLER_BOND_ESCROW_WALLET!,
    minAmountUi: config.RHIVE_CALLER_SUBMIT_BOND_TOKENS,
    decimals,
  });
  if (!bondCheck.verified || bondCheck.senderWallet !== wallet) {
    throw new HttpError(400, bondCheck.error ?? "Bond transaction could not be verified from your linked wallet");
  }

  const used = await supabase
    .from("used_transactions")
    .select("signature")
    .eq("signature", input.bond_tx_signature)
    .maybeSingle();
  if (used.error) throwDb(used.error, "bond tx idempotency");
  if (used.data) throw new HttpError(409, "Bond transaction was already used");

  const profile = await supabase.from("profiles").select("x_username").eq("id", profileId).maybeSingle();
  if (profile.error) throwDb(profile.error, "profile x for callers");
  const profileX = normalizeXUsername(profile.data?.x_username as string | null);
  const xMatch = input.platform === "x" && profileX !== null && profileX === handle;

  const calledAt = input.called_at ? new Date(input.called_at) : new Date();
  if (Number.isNaN(calledAt.getTime())) throw new HttpError(400, "Invalid called_at");
  const priced = await resolveMcForNewCallerCall({ tokenCa, calledAt });
  const dex = priced.snapshot;
  const quality = priced.quality;

  const moderationStatus = xMatch ? "published" : "pending";

  const existingCaller = await supabase.from("callers").select("id").eq("handle", handle).maybeSingle();
  if (existingCaller.error) throwDb(existingCaller.error, "lookup caller");

  let callerId = existingCaller.data?.id as string | undefined;
  if (!callerId) {
    const inserted = await supabase
      .from("callers")
      .insert({
        handle,
        display_name: handle,
        platform: input.platform,
        profile_url: input.post_url,
        is_demo: false,
      })
      .select("id")
      .single();
    if (inserted.error) throwDb(inserted.error, "create caller");
    callerId = inserted.data.id as string;
  }

  await supabase.from("used_transactions").insert({
    signature: input.bond_tx_signature,
    purpose: "caller_bond",
  });

  const callRow = await supabase
    .from("caller_calls")
    .insert({
      caller_id: callerId,
      submitted_by_profile_id: profileId,
      token_ca: tokenCa,
      token_symbol: dex.symbol,
      token_name: dex.name,
      post_url: input.post_url,
      called_at: calledAt.toISOString(),
      pair_address: dex.pairAddress,
      entry_mc: priced.entryMc,
      entry_liquidity_usd: dex.liquidityUsd,
      peak_mc: priced.peakMc,
      current_mc: priced.currentMc,
      quality_passed:
        quality.qualityPassed && priced.entryMc >= 5_000 && priced.entryMc > 2,
      is_high_risk: quality.isHighRisk,
      moderation_status: moderationStatus,
      tracking_status:
        priced.entryMc <= 2 || !(priced.entryMc > 0) ? "untracked" : "tracking",
      bond_tx_signature: input.bond_tx_signature,
      bond_amount_ui: bondCheck.receivedUi ?? config.RHIVE_CALLER_SUBMIT_BOND_TOKENS,
      bond_status: "locked",
      is_demo: false,
      is_win:
        priced.entryMc >= 5_000 &&
        priced.entryMc > 2 &&
        priced.peakMc >= priced.entryMc * config.CALLER_WIN_PEAK_MULTIPLE,
      win_eligible_since: priced.winEligibleSinceIso,
    })
    .select("id")
    .single();
  if (callRow.error) throwDb(callRow.error, "insert caller call");

  const callId = callRow.data.id as string;

  if (moderationStatus === "published") {
    if (bondEscrowCanSign()) {
      const refundTx = await returnCallerBondToWallet(wallet, bondCheck.receivedUi ?? config.RHIVE_CALLER_SUBMIT_BOND_TOKENS);
      await supabase
        .from("caller_calls")
        .update({ bond_status: "returned", bond_refund_tx_signature: refundTx })
        .eq("id", callId);
    }
    await refreshCallerStatsDb(callerId);
    await refreshAllCallerRanksDb();
  } else {
    await notifyCallerAdmin(
      [
        "<b>Callers — pending review</b>",
        `Call <code>#${callId.slice(0, 8)}</code>`,
        `Handle: ${handle} (${input.platform})`,
        `CA: <code>${tokenCa.slice(0, 8)}…</code>`,
        `Profile: <code>${profileId}</code>`,
        "",
        "SIWS: POST /api/admin/callers/calls/" + callId + "/approve",
      ].join("\n"),
    );
  }

  return {
    ok: true,
    callId,
    callerId,
    handle,
    moderationStatus,
    qualityPassed: quality.qualityPassed,
    autoPublished: moderationStatus === "published",
    bondReturned: moderationStatus === "published" && bondEscrowCanSign(),
  };
}