import { supabase, throwDb } from "../config.js";
import { xTierRefreshLastMs, X_TIER_REFRESH_MS } from "../lib/eligibilityPolicy.js";
import { persistXBadge } from "../lib/xBadge.js";
import { getUserProfile } from "../services/twitter.js";

export async function refreshXPayTierIfStale(
  userId: string,
  profile: {
    x_username: string | null;
    ai_verification_notes?: unknown;
  },
): Promise<boolean> {
  const xUsername = profile.x_username?.trim();
  if (!xUsername) return false;

  const notes = (profile.ai_verification_notes ?? {}) as Record<string, unknown>;
  const lastMs = xTierRefreshLastMs(notes);
  if (lastMs !== null && Date.now() - lastMs < X_TIER_REFRESH_MS) return false;

  try {
    const xProfile = await getUserProfile(xUsername, { requireMinAge: false });
    await persistXBadge(userId, xProfile.badgeType);
    const refreshedAt = new Date().toISOString();
    const merged = { ...notes, xTierRefreshedAt: refreshedAt };
    const saved = await supabase.from("profiles").update({ ai_verification_notes: merged }).eq("id", userId);
    if (saved.error) throwDb(saved.error, "save x tier refresh timestamp");
    return true;
  } catch (error) {
    console.warn("[xTier] refresh failed; keeping stored tier", error);
    return false;
  }
}