import { randomBytes } from "node:crypto";
import { HttpError, supabase, throwDb } from "../config.js";

/** Unambiguous charset (no 0/O, 1/l/I). */
const CODE_ALPHABET = "abcdefghjkmnopqrstuvwxyz23456789";
const CODE_LENGTH = 8;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isReferralUuid(value: string): boolean {
  return UUID_RE.test(value.trim());
}

export function normalizeReferralRef(value: string): string {
  return value.trim();
}

function randomReferralCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[bytes[i]! % CODE_ALPHABET.length];
  }
  return out;
}

export async function ensureProfileReferralCode(userId: string): Promise<string> {
  const loaded = await supabase.from("profiles").select("referral_code").eq("id", userId).maybeSingle();
  if (loaded.error) throwDb(loaded.error, "load referral_code");
  if (!loaded.data) throw new HttpError(404, "Profile not found");

  const existing = (loaded.data.referral_code as string | null)?.trim();
  if (existing) return existing;

  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = randomReferralCode();
    const saved = await supabase
      .from("profiles")
      .update({ referral_code: candidate })
      .eq("id", userId)
      .is("referral_code", null)
      .select("referral_code")
      .maybeSingle();
    if (saved.error) {
      if (saved.error.code === "23505") continue;
      throwDb(saved.error, "assign referral_code");
    }
    if (saved.data?.referral_code) return saved.data.referral_code as string;
    const raced = await supabase.from("profiles").select("referral_code").eq("id", userId).maybeSingle();
    if (raced.error) throwDb(raced.error, "reload referral_code");
    const after = (raced.data?.referral_code as string | null)?.trim();
    if (after) return after;
  }

  throw new HttpError(503, "Could not assign a referral code. Try again.");
}

/** Resolve ?ref= short code or legacy user UUID to referrer profile id. */
export async function resolveReferrerUserId(ref: string): Promise<string> {
  const token = normalizeReferralRef(ref);
  if (!token) throw new HttpError(400, "referralCode or ref is required");

  if (isReferralUuid(token)) {
    const byId = await supabase.from("profiles").select("id").eq("id", token).maybeSingle();
    if (byId.error) throwDb(byId.error, "resolve referrer uuid");
    if (!byId.data) throw new HttpError(404, "Referrer not found");
    return byId.data.id as string;
  }

  if (token.length < 6 || token.length > 20) {
    throw new HttpError(400, "Referral code is invalid");
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(token)) {
    throw new HttpError(400, "Referral code is invalid");
  }

  const byCode = await supabase
    .from("profiles")
    .select("id")
    .ilike("referral_code", token)
    .maybeSingle();
  if (byCode.error) throwDb(byCode.error, "resolve referrer code");
  if (!byCode.data) throw new HttpError(404, "Referrer not found");
  return byCode.data.id as string;
}