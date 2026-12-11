import { HttpError, supabase, throwDb } from "../config.js";

const COUNTABLE_AD_STATUSES = new Set(["active"]);

export function assertAdBookingCountable(status: string, metric: "clicks" | "impressions"): void {
  if (!COUNTABLE_AD_STATUSES.has(status)) {
    throw new HttpError(404, metric === "clicks" ? "Ad link is not live" : "Ad is not live");
  }
}

export async function bumpAdStat(bookingId: string, field: "clicks" | "impressions"): Promise<number> {
  const row = await supabase
    .from("ad_banner_bookings")
    .select("id, status, target_url")
    .eq("id", bookingId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load ad for stats");
  if (!row.data) throw new HttpError(404, "Ad not found");

  assertAdBookingCountable(String(row.data.status ?? ""), field);
  if (field === "clicks" && !row.data.target_url) throw new HttpError(404, "Ad has no target URL");

  const bumped = await supabase.rpc("bump_ad_stat", { p_id: bookingId, p_field: field });
  if (bumped.error) throwDb(bumped.error, `count ad ${field}`);
  return Number(bumped.data ?? 0);
}