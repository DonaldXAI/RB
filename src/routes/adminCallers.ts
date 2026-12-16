import { Router } from "express";
import { z } from "zod";
import { config, HttpError, parseBody, supabase, throwDb } from "../config.js";
import { refreshAllCallerRanksDb, refreshCallerStatsDb } from "../services/callerAnalytics.js";
import { reconcileCallerCallPrices } from "../services/callerCallTracking.js";
import { resolveMcForNewCallerCall } from "../services/callerPriceTracker.js";
import { bondEscrowCanSign, forfeitCallerBond, returnCallerBondToWallet } from "../services/rhiveBondEscrow.js";

const router = Router();

async function loadPendingCall(callId: string) {
  const row = await supabase
    .from("caller_calls")
    .select("*, callers(handle), submitted_by_profile_id")
    .eq("id", callId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load caller call");
  if (!row.data) throw new HttpError(404, "Call not found");
  if (row.data.moderation_status !== "pending") {
    throw new HttpError(409, "Call is not pending review");
  }
  return row.data as Record<string, unknown>;
}

async function submitterWallet(profileId: string | null): Promise<string | null> {
  if (!profileId) return null;
  const row = await supabase.from("profiles").select("wallet_address").eq("id", profileId).maybeSingle();
  if (row.error || !row.data) return null;
  const w = (row.data.wallet_address as string | undefined)?.trim();
  return w && w.length >= 32 ? w : null;
}

router.post("/calls/:callId/approve", async (req, res, next) => {
  try {
    const call = await loadPendingCall(req.params.callId);
    const callId = call.id as string;
    const callerId = call.caller_id as string;
    const amountUi = Number(call.bond_amount_ui ?? config.RHIVE_CALLER_SUBMIT_BOND_TOKENS);
    const profileId = call.submitted_by_profile_id as string | null;
    const wallet = await submitterWallet(profileId);

    const tokenCa = call.token_ca as string;
    const calledAt = new Date(call.called_at as string);
    const priced = await resolveMcForNewCallerCall({ tokenCa, calledAt });

    const patch = await supabase
      .from("caller_calls")
      .update({
        moderation_status: "published",
        tracking_status: "tracking",
        token_symbol: priced.snapshot.symbol,
        token_name: priced.snapshot.name,
        pair_address: priced.snapshot.pairAddress,
        entry_mc: priced.entryMc,
        peak_mc: priced.peakMc,
        current_mc: priced.currentMc,
        entry_liquidity_usd: priced.snapshot.liquidityUsd,
        quality_passed: priced.quality.qualityPassed,
        is_high_risk: priced.quality.isHighRisk,
        win_eligible_since: priced.winEligibleSinceIso,
        is_win: priced.sustained2xWin,
      })
      .eq("id", callId);
    if (patch.error) throwDb(patch.error, "approve caller call");

    let bondRefundTx: string | null = null;
    if (wallet && bondEscrowCanSign() && call.bond_status === "locked") {
      bondRefundTx = await returnCallerBondToWallet(wallet, amountUi);
      await supabase
        .from("caller_calls")
        .update({ bond_status: "returned", bond_refund_tx_signature: bondRefundTx })
        .eq("id", callId);
    }

    await refreshCallerStatsDb(callerId);
    await refreshAllCallerRanksDb();

    res.json({ ok: true, callId, bondRefundTx });
  } catch (error) {
    next(error);
  }
});

const rejectSchema = z
  .object({
    reason: z.enum(["spam", "scam", "wrong_ca", "impersonation", "other"]),
  })
  .strict();

router.post("/calls/:callId/reject", async (req, res, next) => {
  try {
    const call = await loadPendingCall(req.params.callId);
    const body = parseBody(rejectSchema, req.body ?? {});
    const callId = call.id as string;
    const amountUi = Number(call.bond_amount_ui ?? config.RHIVE_CALLER_SUBMIT_BOND_TOKENS);
    const profileId = call.submitted_by_profile_id as string | null;
    const wallet = await submitterWallet(profileId);

    await supabase
      .from("caller_calls")
      .update({
        moderation_status: "rejected",
        reject_reason: body.reason,
        bond_status: "forfeited",
      })
      .eq("id", callId);

    let bondResult = null;
    if (wallet && bondEscrowCanSign() && call.bond_status === "locked") {
      bondResult = await forfeitCallerBond(wallet, amountUi, config.RHIVE_CALLER_SUBMIT_BOND_BURN_PCT);
    }

    res.json({ ok: true, callId, bond: bondResult });
  } catch (error) {
    next(error);
  }
});

router.post("/reconcile-prices", async (req, res, next) => {
  try {
    const body = parseBody(
      z
        .object({
          maxAgeDays: z.coerce.number().int().min(1).max(365).optional(),
          repairPoolMc: z.boolean().optional(),
          /** fixed9: targeted repair, e.g. ["tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc"]. */
          tokenCas: z.array(z.string().min(32).max(48)).max(50).optional(),
        })
        .strict(),
      req.body ?? {},
    );
    const result = await reconcileCallerCallPrices({
      maxAgeDays: body.maxAgeDays ?? 90,
      repairPoolMc: body.repairPoolMc === true,
      tokenCas: body.tokenCas,
    });
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

router.get("/calls/pending", async (_req, res, next) => {
  try {
    const row = await supabase
      .from("caller_calls")
      .select("id, caller_id, token_ca, created_at, callers(handle), submitted_by_profile_id")
      .eq("moderation_status", "pending")
      .order("created_at", { ascending: true })
      .limit(50);
    if (row.error) throwDb(row.error, "list pending calls");
    res.json({ ok: true, calls: row.data ?? [] });
  } catch (error) {
    next(error);
  }
});

export default router;