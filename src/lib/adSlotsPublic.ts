import {
  AD_DURATION_HOURS,
  AD_PRICE_USDC,
  AD_QUEUE_SLOT_COUNT,
  AD_VISIBLE_SLOT_COUNT,
  supabase,
  throwDb,
} from "../config.js";
import { adAddonCatalogList } from "../lib/adAddons.js";
import { padAdSections } from "../lib/adSlots.js";

export const publicAdBannerColumns =
  "id, user_id, headline, image_url, target_url, status, starts_on, starts_at, ends_at, impressions, clicks, expires_at, created_at, price_usdc, addons, addon_fulfillment, queue_priority";

type AdRow = Record<string, unknown>;

export async function loadPublicAdSlotsPayload() {
  const active = await supabase
    .from("ad_banner_bookings")
    .select(publicAdBannerColumns)
    .eq("status", "active")
    .order("starts_at", { ascending: true })
    .limit(AD_VISIBLE_SLOT_COUNT);
  if (active.error) throwDb(active.error, "load active ads");

  const queued = await supabase
    .from("ad_banner_bookings")
    .select(publicAdBannerColumns)
    .eq("status", "queued")
    .order("starts_at", { ascending: true })
    .limit(AD_QUEUE_SLOT_COUNT);
  if (queued.error) throwDb(queued.error, "load queued ads");

  const visibleRows = (active.data ?? []) as AdRow[];
  const queueRows = ((queued.data ?? []) as AdRow[]).sort((a, b) => {
    const pri = Number(b.queue_priority ?? 0) - Number(a.queue_priority ?? 0);
    if (pri !== 0) return pri;
    return Date.parse(String(a.created_at ?? 0)) - Date.parse(String(b.created_at ?? 0));
  });
  const padded = padAdSections(visibleRows, queueRows);

  return {
    ok: true as const,
    slotCount: AD_VISIBLE_SLOT_COUNT + AD_QUEUE_SLOT_COUNT,
    visibleSlotCount: AD_VISIBLE_SLOT_COUNT,
    queueSlotCount: AD_QUEUE_SLOT_COUNT,
    priceUsdc: AD_PRICE_USDC,
    durationHours: AD_DURATION_HOURS,
    addons: adAddonCatalogList(),
    visible: padded.visible,
    queue: padded.queue,
    slots: padded.slots,
    slotMeta: padded.slotMeta,
    active: visibleRows[0] ?? null,
    filledCount: padded.slots.filter(Boolean).length,
  };
}