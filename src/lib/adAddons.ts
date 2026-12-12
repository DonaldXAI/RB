import { AD_PRICE_USDC, HttpError } from "../config.js";

/** Paid reach add-ons bundled with homepage banner bookings (USDC). */
export const AD_ADDON_IDS = [
  "telegram_channel_boost",
  "x_channel_boost",
  "telegram_pin",
  "x_pin",
] as const;

export type AdAddonId = (typeof AD_ADDON_IDS)[number];

export type AdAddonCatalogItem = {
  id: AdAddonId;
  label: string;
  description: string;
  priceUsdc: number;
  /** `auto` = backend can fulfill when the slot goes live; `manual` = RaidHive team (X / pin). */
  fulfillment: "auto" | "manual";
  requires?: AdAddonId[];
  /** UI: show as a toggle under the parent spotlight add-on (pin surcharge). */
  toggleUnder?: AdAddonId;
};

export const AD_ADDON_CATALOG: Record<AdAddonId, AdAddonCatalogItem> = {
  telegram_channel_boost: {
    id: "telegram_channel_boost",
    label: "Telegram channel spotlight",
    description: "Dedicated post in the official RaidHive Telegram channel when your banner goes live.",
    priceUsdc: 85,
    fulfillment: "auto",
  },
  x_channel_boost: {
    id: "x_channel_boost",
    label: "X account spotlight",
    description: "Post from the official @RaidHiveXYZ X account when your banner goes live (team fulfillment).",
    priceUsdc: 100,
    fulfillment: "manual",
  },
  telegram_pin: {
    id: "telegram_pin",
    label: "Pin on Telegram (24h)",
    description: "Adds $50 — pin the Telegram spotlight post for 24 hours.",
    priceUsdc: 50,
    fulfillment: "auto",
    requires: ["telegram_channel_boost"],
    toggleUnder: "telegram_channel_boost",
  },
  x_pin: {
    id: "x_pin",
    label: "Pin on X (24h)",
    description: "Adds $100 — pin the @RaidHiveXYZ spotlight post for 24 hours.",
    priceUsdc: 100,
    fulfillment: "manual",
    requires: ["x_channel_boost"],
    toggleUnder: "x_channel_boost",
  },
};

export type AdAddonFulfillmentStatus = "pending" | "completed" | "skipped";

export type AdAddonFulfillmentMap = Partial<Record<AdAddonId, AdAddonFulfillmentStatus>>;

export function adAddonCatalogList(): AdAddonCatalogItem[] {
  return AD_ADDON_IDS.map((id) => AD_ADDON_CATALOG[id]);
}

export function parseAdAddonIds(raw: unknown): AdAddonId[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, "addons must be an array of add-on ids");
  const unique = new Set<AdAddonId>();
  for (const item of raw) {
    if (typeof item !== "string") throw new HttpError(400, "Invalid add-on id");
    const id = item.trim() as AdAddonId;
    if (!AD_ADDON_CATALOG[id]) throw new HttpError(400, `Unknown ad add-on: ${item}`);
    unique.add(id);
  }
  const ids = [...unique];
  for (const id of ids) {
    const requires = AD_ADDON_CATALOG[id].requires ?? [];
    for (const req of requires) {
      if (!ids.includes(req)) {
        throw new HttpError(400, `Add-on "${id}" requires "${req}"`);
      }
    }
  }
  return ids;
}

export function adAddonsSubtotalUsdc(ids: AdAddonId[]): number {
  return ids.reduce((sum, id) => sum + AD_ADDON_CATALOG[id].priceUsdc, 0);
}

export function initialAddonFulfillment(ids: AdAddonId[]): AdAddonFulfillmentMap {
  const map: AdAddonFulfillmentMap = {};
  for (const id of ids) map[id] = "pending";
  return map;
}

export type AdAddonFulfillmentPayload = AdAddonFulfillmentMap & { promoXUrl?: string };

/** Stored in `addon_fulfillment` jsonb (add-on statuses + optional promo metadata). */
export function buildAddonFulfillment(
  ids: AdAddonId[],
  extras?: { promoXUrl?: string },
): AdAddonFulfillmentPayload {
  const map: AdAddonFulfillmentPayload = { ...initialAddonFulfillment(ids) };
  const x = extras?.promoXUrl?.trim();
  if (x) map.promoXUrl = x;
  return map;
}

export function addonQuoteLines(ids: AdAddonId[]): Array<{ id: AdAddonId; label: string; priceUsdc: number }> {
  return ids.map((id) => ({
    id,
    label: AD_ADDON_CATALOG[id].label,
    priceUsdc: AD_ADDON_CATALOG[id].priceUsdc,
  }));
}

/** Sum of every add-on if all selected (85+50+100+100 = 335 at current catalog). */
export function maxAdAddonsUsdc(): number {
  return adAddonsSubtotalUsdc([...AD_ADDON_IDS]);
}

export function maxAdListTotalUsdc(): number {
  return AD_PRICE_USDC + maxAdAddonsUsdc();
}

/** API status values for paid / pipeline banner rows (not slot grid meta). */
export const AD_BANNER_BOOKING_STATUSES = [
  "reserved",
  "scheduled",
  "queued",
  "active",
  "completed",
  "expired",
  "refunded",
] as const;

export type AdBannerBookingStatus = (typeof AD_BANNER_BOOKING_STATUSES)[number];

/** UI helper: `booked` is not stored — use reserved (unpaid hold) or scheduled/queued/active (paid). */
export function adBannerUiPhase(
  status: string,
  startsAtIso?: string | null,
): "holding" | "scheduled" | "queued" | "live" | "ended" | "unknown" {
  const normalized = status.trim().toLowerCase();
  if (!AD_BANNER_BOOKING_STATUSES.includes(normalized as AdBannerBookingStatus)) return "unknown";
  if (normalized === "reserved") return "holding";
  if (normalized === "active") return "live";
  if (normalized === "completed" || normalized === "expired" || normalized === "refunded") return "ended";
  if (normalized === "scheduled") return "scheduled";
  if (normalized === "queued") {
    if (startsAtIso) {
      const start = Date.parse(startsAtIso);
      if (Number.isFinite(start) && start > Date.now()) return "scheduled";
    }
    return "queued";
  }
  return "unknown";
}

export function enrichAdBookingRow<T extends Record<string, unknown>>(row: T): T & { uiPhase: ReturnType<typeof adBannerUiPhase> } {
  const status = String(row.status ?? "");
  const startsAt = typeof row.starts_at === "string" ? row.starts_at : null;
  return { ...row, uiPhase: adBannerUiPhase(status, startsAt) };
}