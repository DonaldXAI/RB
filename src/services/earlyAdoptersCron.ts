import { supabase } from "../config.js";
import { EA_GHOST_DAYS, EA_GHOST_STRIKE_MAX } from "../lib/earlyAdopters/constants.js";

export async function expireEaSubscriptions(): Promise<number> {
  const now = new Date().toISOString();
  const updated = await supabase
    .from("ea_founder_subscriptions")
    .update({ status: "expired" })
    .eq("status", "active")
    .lte("current_period_end", now)
    .select("id");
  if (updated.error) throw new Error(updated.error.message);
  return updated.data?.length ?? 0;
}

export async function processEaGhostInvites(): Promise<number> {
  const dueBefore = new Date(Date.now() - EA_GHOST_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const rows = await supabase
    .from("ea_invites")
    .select("id, tester_user_id, status, accepted_at")
    .eq("status", "accepted")
    .not("accepted_at", "is", null)
    .lte("accepted_at", dueBefore);
  if (rows.error) throw new Error(rows.error.message);

  let strikes = 0;
  for (const inv of rows.data ?? []) {
    const report = await supabase.from("ea_reports").select("id").eq("invite_id", inv.id).maybeSingle();
    if (report.error) continue;
    if (report.data) continue;

    await supabase.from("ea_invites").update({ status: "expired" }).eq("id", inv.id).eq("status", "accepted");

    const prof = await supabase
      .from("ea_tester_profiles")
      .select("ghost_streak, is_available")
      .eq("user_id", inv.tester_user_id)
      .maybeSingle();
    if (!prof.data) continue;
    const nextStreak = Number(prof.data.ghost_streak ?? 0) + 1;
    await supabase
      .from("ea_tester_profiles")
      .update({
        ghost_streak: nextStreak,
        is_available: nextStreak >= EA_GHOST_STRIKE_MAX ? false : prof.data.is_available,
      })
      .eq("user_id", inv.tester_user_id);
    strikes += 1;
  }
  return strikes;
}