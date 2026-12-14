import { supabase } from "../config.js";

export type SecurityEventKind =
  | "eligibility.verify"
  | "eligibility.ai_capped"
  | "wallet.linked"
  | "rhive.perks_revoked"
  | "rhive.perks_enforced"
  | "payout.blocked_min_age";

export async function logSecurityEvent(input: {
  userId: string;
  kind: SecurityEventKind;
  details?: Record<string, unknown>;
}): Promise<void> {
  const row = await supabase.from("user_security_events").insert({
    user_id: input.userId,
    kind: input.kind,
    details: input.details ?? {},
  });
  if (row.error) {
    const msg = row.error.message.toLowerCase();
    if (msg.includes("user_security_events") && msg.includes("does not exist")) {
      console.warn("[security] user_security_events missing — run sql/rhive_utility_extensions.sql");
      return;
    }
    console.error(`[security] ${input.kind}: ${row.error.message}`);
  }
}