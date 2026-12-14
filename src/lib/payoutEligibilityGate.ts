import { config, HttpError, supabase, throwDb } from "../config.js";
import { parseNotesIsoMs } from "./eligibilityPolicy.js";

export async function assertPayoutAgeGate(userId: string): Promise<void> {
  const minDays = config.MIN_DAYS_VERIFIED_BEFORE_PAYOUT;
  if (minDays <= 0) return;

  const row = await supabase
    .from("profiles")
    .select("verification_status, is_crypto_verified, ai_verification_notes, created_at")
    .eq("id", userId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load profile for payout gate");
  if (!row.data) throw new HttpError(404, "Profile not found");

  if (row.data.is_crypto_verified !== true || row.data.verification_status !== "verified") {
    throw new HttpError(403, "Complete RaidHive eligibility verification before requesting a payout.");
  }

  const prior = await supabase
    .from("payout_requests")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("request_type", "raider_payout");
  if (prior.error) throwDb(prior.error, "count prior payouts");
  if ((prior.count ?? 0) > 0) return;

  const notes = (row.data.ai_verification_notes ?? {}) as Record<string, unknown>;
  const verifiedAtMs =
    parseNotesIsoMs(notes, "walletCompletedAt") ??
    parseNotesIsoMs(notes, "eligibilityXLastCheckAt") ??
    parseNotesIsoMs(notes, "eligibilityLastCheckAt") ??
    Date.parse(row.data.created_at as string);

  if (!Number.isFinite(verifiedAtMs)) {
    throw new HttpError(403, "Payout timing could not be verified. Try again later.");
  }

  const minMs = minDays * 24 * 60 * 60 * 1000;
  if (Date.now() - verifiedAtMs < minMs) {
    const readyAt = new Date(verifiedAtMs + minMs).toISOString();
    throw new HttpError(
      403,
      `First payout is available ${minDays} day(s) after RaidHive verification. Try again after ${readyAt}.`,
      { payoutAvailableAt: readyAt },
    );
  }
}