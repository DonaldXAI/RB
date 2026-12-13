import { asUsdc, supabase, throwDb } from "../../config.js";
import { EA_QUALIFYING_BOUNTIES, EA_QUALIFYING_MIN_USDC } from "./constants.js";

export async function countQualifyingBounties(founderId: string): Promise<number> {
  const rows = await supabase
    .from("campaigns")
    .select("id, total_budget_usdc, status")
    .eq("founder_id", founderId)
    .in("status", ["active", "completed"]);
  if (rows.error) throwDb(rows.error, "load qualifying campaigns");
  return (rows.data ?? []).filter((row) => asUsdc(row.total_budget_usdc) >= EA_QUALIFYING_MIN_USDC).length;
}

export async function founderGateSnapshot(founderId: string) {
  const qualifying = await countQualifyingBounties(founderId);
  const sub = await loadActiveSubscription(founderId);
  return {
    qualifyingBounties: qualifying,
    qualifyingRequired: EA_QUALIFYING_BOUNTIES,
    qualifyingMinUsdc: EA_QUALIFYING_MIN_USDC,
    qualified: qualifying >= EA_QUALIFYING_BOUNTIES,
    subscriptionActive: Boolean(sub),
    subscription: sub,
  };
}

export type EaSubscriptionRow = {
  id: string;
  founder_id: string;
  current_period_end: string;
  invites_used: number;
  invites_limit: number;
  status: string;
};

export async function loadActiveSubscription(founderId: string): Promise<EaSubscriptionRow | null> {
  const now = new Date().toISOString();
  const row = await supabase
    .from("ea_founder_subscriptions")
    .select("id, founder_id, current_period_end, invites_used, invites_limit, status")
    .eq("founder_id", founderId)
    .eq("status", "active")
    .gt("current_period_end", now)
    .order("current_period_end", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load ea subscription");
  return (row.data as EaSubscriptionRow | null) ?? null;
}

/** Active sub or within 48h post-expiry for existing missions only — no new invites. */
export async function subscriptionAccess(founderId: string): Promise<{
  canBrowseDirectory: boolean;
  canSendInvites: boolean;
  sub: EaSubscriptionRow | null;
}> {
  const sub = await loadActiveSubscription(founderId);
  if (sub) {
    return { canBrowseDirectory: true, canSendInvites: true, sub };
  }
  const grace = await supabase
    .from("ea_founder_subscriptions")
    .select("id, founder_id, current_period_end, invites_used, invites_limit, status")
    .eq("founder_id", founderId)
    .eq("status", "active")
    .order("current_period_end", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (grace.error) throwDb(grace.error, "load ea subscription grace");
  const ended = grace.data as EaSubscriptionRow | null;
  if (!ended) return { canBrowseDirectory: false, canSendInvites: false, sub: null };
  const endMs = Date.parse(ended.current_period_end);
  const graceMs = 48 * 60 * 60 * 1000;
  const inGrace = Date.now() <= endMs + graceMs;
  return {
    canBrowseDirectory: inGrace,
    canSendInvites: false,
    sub: null,
  };
}