import { config, HttpError, supabase, throwDb } from "../config.js";
import { publicRhivePerks, type RhiveTier } from "../lib/rhiveTier.js";
import { resolveRhiveTierForWallet, type RhiveTierSnapshot } from "./rhiveBalance.js";

const PROFILE_TIER_MAX_AGE_MS = 15 * 60 * 1000;

type ProfileRhiveRow = {
  wallet_address: string | null;
  rhive_perks_opt_in: boolean | null;
  rhive_tier: string | null;
  rhive_usd_value: number | string | null;
  rhive_balance: number | string | null;
  rhive_tier_checked_at: string | null;
};

const profileRhiveSelect =
  "wallet_address, rhive_perks_opt_in, rhive_tier, rhive_usd_value, rhive_balance, rhive_tier_checked_at";

export async function walletOnProfile(userId: string): Promise<string | null> {
  const row = await supabase.from("profiles").select("wallet_address").eq("id", userId).maybeSingle();
  if (row.error) throwDb(row.error, "load profile wallet");
  const wallet = row.data?.wallet_address?.trim();
  return wallet && wallet.length >= 32 ? wallet : null;
}

export async function persistRhiveTierSnapshot(userId: string, snapshot: RhiveTierSnapshot): Promise<void> {
  const updated = await supabase
    .from("profiles")
    .update({
      rhive_tier: snapshot.tier,
      rhive_usd_value: snapshot.usdValue,
      rhive_balance: snapshot.tokenBalance,
      rhive_tier_checked_at: snapshot.checkedAt,
    })
    .eq("id", userId);
  if (updated.error) {
    const msg = updated.error.message.toLowerCase();
    if (msg.includes("rhive_tier") && msg.includes("does not exist")) {
      console.warn("[rhive] profile tier columns missing — run sql/profiles_rhive_tier.sql");
      return;
    }
    throwDb(updated.error, "save rhive tier");
  }
}

export async function setRhivePerksOptIn(userId: string, optIn: boolean): Promise<boolean> {
  const updated = await supabase.from("profiles").update({ rhive_perks_opt_in: optIn }).eq("id", userId);
  if (updated.error) {
    const msg = updated.error.message.toLowerCase();
    if (msg.includes("rhive_perks_opt_in") && msg.includes("does not exist")) {
      throw new HttpError(503, "Run sql/profiles_rhive_tier.sql before enabling $RHIVE perks");
    }
    throwDb(updated.error, "save rhive perks opt-in");
  }
  return optIn;
}

export async function founderRhivePerksOptIn(userId: string): Promise<boolean> {
  const row = await supabase.from("profiles").select("rhive_perks_opt_in").eq("id", userId).maybeSingle();
  if (row.error) throwDb(row.error, "load rhive perks opt-in");
  return row.data?.rhive_perks_opt_in === true;
}

function profileSnapshotStale(row: ProfileRhiveRow | null): boolean {
  if (!row?.rhive_tier_checked_at) return true;
  return Date.now() - Date.parse(row.rhive_tier_checked_at) > PROFILE_TIER_MAX_AGE_MS;
}

function snapshotFromRow(wallet: string, row: ProfileRhiveRow): RhiveTierSnapshot {
  const tier = (row.rhive_tier as RhiveTier | null) ?? "starter";
  return {
    enabled: config.rhiveTiersEnabled,
    wallet,
    mint: config.RHIVE_MINT_ADDRESS ?? null,
    tier,
    tokenBalance: Number(row.rhive_balance ?? 0),
    usdValue: Number(row.rhive_usd_value ?? 0),
    usdPrice: null,
    perks: publicRhivePerks(tier),
    checkedAt: row.rhive_tier_checked_at ?? new Date().toISOString(),
    priceSource: "unavailable",
  };
}

/** Optional tier lookup for profile wallet — does not enable perks by itself. */
export async function resolveRhiveTierForUser(
  userId: string,
  options?: { refresh?: boolean },
): Promise<{ wallet: string | null; snapshot: RhiveTierSnapshot | null; perksOptIn: boolean }> {
  const row = await supabase.from("profiles").select(profileRhiveSelect).eq("id", userId).maybeSingle();
  if (row.error) throwDb(row.error, "load profile rhive");

  const perksOptIn = row.data?.rhive_perks_opt_in === true;
  const wallet = row.data?.wallet_address?.trim() ?? null;
  if (!wallet || wallet.length < 32) {
    return { wallet: null, snapshot: null, perksOptIn };
  }

  const profileRow = row.data as ProfileRhiveRow;
  const shouldRefresh =
    options?.refresh === true || (perksOptIn && profileSnapshotStale(profileRow));

  if (!shouldRefresh && profileRow.rhive_tier) {
    return { wallet, snapshot: snapshotFromRow(wallet, profileRow), perksOptIn };
  }

  if (options?.refresh !== true && !perksOptIn) {
    if (profileRow.rhive_tier) {
      return { wallet, snapshot: snapshotFromRow(wallet, profileRow), perksOptIn };
    }
    return { wallet, snapshot: null, perksOptIn };
  }

  const snapshot = await resolveRhiveTierForWallet(wallet, { skipCache: options?.refresh });
  await persistRhiveTierSnapshot(userId, snapshot);
  return { wallet, snapshot, perksOptIn };
}

export type RhivePerksContext = {
  perksOptIn: boolean;
  /** User chose perks and mint is live — apply payout / pool / fee bonuses. */
  perksActive: boolean;
  wallet: string | null;
  snapshot: RhiveTierSnapshot | null;
  activeTier: RhiveTier | null;
};

export async function getRhivePerksContext(
  userId: string,
  options?: { refresh?: boolean },
): Promise<RhivePerksContext> {
  const { wallet, snapshot, perksOptIn } = await resolveRhiveTierForUser(userId, options);
  const perksActive = perksOptIn && config.rhiveTiersEnabled && Boolean(snapshot);
  return {
    perksOptIn,
    perksActive,
    wallet,
    snapshot,
    activeTier: perksActive && snapshot ? snapshot.tier : null,
  };
}