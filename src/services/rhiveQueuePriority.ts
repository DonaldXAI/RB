import { supabase } from "../config.js";

/** Best-effort column updates when sql/rhive_utility_extensions.sql is applied. */
export async function trySetCampaignComplianceQueuePriority(
  campaignId: string,
  priority: number,
): Promise<void> {
  if (priority <= 0) return;
  const updated = await supabase
    .from("campaigns")
    .update({ compliance_queue_priority: priority })
    .eq("id", campaignId);
  if (updated.error) {
    const msg = updated.error.message.toLowerCase();
    if (msg.includes("compliance_queue_priority")) return;
    console.warn(`[rhive] campaign queue priority: ${updated.error.message}`);
  }
}

export async function trySetAdBannerQueuePriority(bookingId: string, priority: number): Promise<void> {
  if (priority <= 0) return;
  const updated = await supabase
    .from("ad_banner_bookings")
    .update({ queue_priority: priority })
    .eq("id", bookingId);
  if (updated.error) {
    const msg = updated.error.message.toLowerCase();
    if (msg.includes("queue_priority")) return;
    console.warn(`[rhive] ad queue priority: ${updated.error.message}`);
  }
}