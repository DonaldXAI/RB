import type { SupabaseClient } from "@supabase/supabase-js";
import { HttpError, throwDb } from "../config.js";
import { EA_MIN_FOLLOWERS } from "../lib/earlyAdopters/constants.js";
import { isCherryProfile } from "./cherryEligibility.js";
import { cherryXStatus, loadCherryXReview, type CherryXStatus } from "./cherryXProfile.js";
import { getUserProfile } from "./twitter.js";

/**
 * Early Adopters inside Cherry: the bio-code-proven X account replaces Connect X OAuth.
 * Main-site Early Adopter rules apply: the X account must be connected (here: ownership proven with the
 * bio code) and have at least EA_MIN_FOLLOWERS followers. RaidHive eligibility (is_crypto_verified) is
 * NOT required, exactly like the main site, so a proven X profile counts even if eligibility failed.
 * Once proven, the application is saved as pending for the same main-site admin application review.
 */

export async function isCherryUser(supabase: SupabaseClient, profileId: string): Promise<boolean> {
  const row = await supabase.from("profiles").select("cherry_id").eq("id", profileId).maybeSingle();
  if (row.error) throwDb(row.error, "load profile cherry_id");
  return isCherryProfile((row.data as { cherry_id?: string | null } | null)?.cherry_id);
}

export type CherryEaIdentity = {
  handle: string;
  xUserId: string | null;
  status: CherryXStatus;
  followers: number | null;
  bioVerified: boolean;
  /** Ownership proven and follower count meets the main-site Early Adopters minimum. */
  ready: boolean;
  followersTooLow: boolean;
};

export const EA_FOLLOWERS_MESSAGE = "X account needs at least " + EA_MIN_FOLLOWERS + " followers";

async function profileFollowers(supabase: SupabaseClient, profileId: string): Promise<number | null> {
  const row = await supabase.from("profiles").select("x_followers").eq("id", profileId).maybeSingle();
  if (row.error) throwDb(row.error, "load profile x_followers for ea");
  const value = (row.data as { x_followers?: number | null } | null)?.x_followers;
  return typeof value === "number" ? value : null;
}

/**
 * Follower count of the proven X account. Fresh from X when possible (same source as Connect X on the
 * main site); otherwise the count saved at the last bio-code check (review row, then profile row).
 */
async function provenFollowers(
  supabase: SupabaseClient,
  profileId: string,
  handle: string,
  reviewFollowers: number | null,
): Promise<number | null> {
  try {
    const fresh = await getUserProfile(handle, { requireMinAge: false });
    if (typeof fresh.followers === "number") return fresh.followers;
  } catch {
    // Fall back to the saved count.
  }
  if (typeof reviewFollowers === "number") return reviewFollowers;
  return profileFollowers(supabase, profileId);
}

/**
 * Returns the bio-code-proven X profile for a Cherry account. Null for non-Cherry users.
 * Ownership is proven when bio_verified_at is set (or the review is approved).
 * With allowMissing, returns the identity even when not ready (callers read ready).
 */
export async function cherryEaIdentity(
  supabase: SupabaseClient,
  profileId: string,
  opts: { allowMissing?: boolean } = {},
): Promise<CherryEaIdentity | null> {
  if (!(await isCherryUser(supabase, profileId))) return null;
  const review = await loadCherryXReview(supabase, profileId);
  const status = cherryXStatus(review);
  const bioVerified = Boolean(review?.bio_verified_at) || status === "approved";
  if (!review || !bioVerified) {
    if (opts.allowMissing) return null;
    throw new HttpError(400, "Verify your X profile with the bio code first before applying.");
  }
  const followers = await provenFollowers(supabase, profileId, review.x_handle, review.x_followers ?? null);
  const followersTooLow = followers !== null && followers < EA_MIN_FOLLOWERS;
  const ready = followers !== null && !followersTooLow;
  if (!ready && !opts.allowMissing) {
    if (followersTooLow) throw new HttpError(403, EA_FOLLOWERS_MESSAGE);
    throw new HttpError(503, "Could not check your X follower count. Please try again.");
  }
  return {
    handle: review.x_handle,
    xUserId: review.x_user_id ?? null,
    status,
    followers,
    bioVerified,
    ready,
    followersTooLow,
  };
}

export async function cherryEaStatus(supabase: SupabaseClient, profileId: string): Promise<CherryXStatus> {
  return cherryXStatus(await loadCherryXReview(supabase, profileId));
}
