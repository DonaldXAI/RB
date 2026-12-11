import { asUsdc } from "../config.js";
import {
  AD_ADDON_CATALOG,
  type AdAddonFulfillmentStatus,
  type AdAddonId,
  adBannerUiPhase,
} from "./adAddons.js";

type BuyerEmbed = {
  id?: string;
  x_username?: string | null;
  display_name?: string | null;
  wallet_address?: string | null;
} | null;

export type AdminAdBookingRow = Record<string, unknown> & {
  id: string;
  user_id?: string;
  headline?: string | null;
  image_url?: string | null;
  target_url?: string | null;
  status: string;
  starts_at?: string | null;
  ends_at?: string | null;
  addons?: unknown;
  addon_fulfillment?: unknown;
  price_usdc?: unknown;
  created_at?: string;
};

export const ADMIN_AD_BOOKING_LIST_SELECT = `id, user_id, headline, image_url, target_url, status, starts_at, ends_at, addons, addon_fulfillment, price_usdc, created_at, buyer:profiles!user_id (id, x_username, display_name, wallet_address)`;

function parseAddonIds(raw: unknown): AdAddonId[] {
  if (!Array.isArray(raw)) return [];
  const ids: AdAddonId[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item in AD_ADDON_CATALOG) ids.push(item as AdAddonId);
  }
  return ids;
}

export function parseAddonFulfillmentMap(raw: unknown): Partial<Record<AdAddonId, AdAddonFulfillmentStatus>> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as Partial<Record<AdAddonId, AdAddonFulfillmentStatus>>;
}

export function mapAdminAdAddonRow(addonId: AdAddonId, status: AdAddonFulfillmentStatus | undefined) {
  const catalog = AD_ADDON_CATALOG[addonId];
  const fulfillmentStatus: AdAddonFulfillmentStatus = status ?? "pending";
  return {
    addonId,
    label: catalog.label,
    description: catalog.description,
    priceUsdc: catalog.priceUsdc,
    fulfillmentMode: catalog.fulfillment,
    fulfillmentStatus,
    needsFulfillment: fulfillmentStatus === "pending",
  };
}

export function mapAdminAdBooking(row: AdminAdBookingRow) {
  const addonIds = parseAddonIds(row.addons);
  const fulfillmentMap = parseAddonFulfillmentMap(row.addon_fulfillment);
  const buyerRaw = row.buyer as BuyerEmbed | BuyerEmbed[] | undefined;
  const buyer = Array.isArray(buyerRaw) ? buyerRaw[0] : buyerRaw ?? null;

  const addons = addonIds.map((id) => mapAdminAdAddonRow(id, fulfillmentMap[id]));

  return {
    bookingId: row.id,
    userId: row.user_id ?? null,
    headline: row.headline ?? "",
    imageUrl: row.image_url ?? null,
    targetUrl: row.target_url ?? "",
    status: row.status,
    uiPhase: adBannerUiPhase(row.status, row.starts_at ?? null),
    startsAt: row.starts_at ?? null,
    endsAt: row.ends_at ?? null,
    priceUsdc: asUsdc(row.price_usdc),
    createdAt: row.created_at ?? null,
    addons,
    buyer: buyer
      ? {
          profileId: buyer.id ?? row.user_id ?? null,
          xUsername: buyer.x_username ?? null,
          displayName: buyer.display_name ?? null,
          walletAddress: buyer.wallet_address ?? null,
        }
      : null,
  };
}

export type AdminAdBookingDto = ReturnType<typeof mapAdminAdBooking>;

export function buildAdminFulfillmentPendingQueue(bookings: AdminAdBookingDto[]) {
  return bookings.flatMap((booking) =>
    booking.addons
      .filter((addon) => addon.fulfillmentStatus === "pending")
      .map((addon) => ({
        bookingId: booking.bookingId,
        addonId: addon.addonId,
        label: addon.label,
        fulfillmentMode: addon.fulfillmentMode,
        headline: booking.headline,
        targetUrl: booking.targetUrl,
        bookingStatus: booking.status,
        uiPhase: booking.uiPhase,
        buyer: booking.buyer,
      })),
  );
}

export function mapAdminAddonFulfillmentResponse(
  bookingId: string,
  map: Partial<Record<AdAddonId, AdAddonFulfillmentStatus>>,
) {
  const entries = Object.entries(map).filter(([id]) => id in AD_ADDON_CATALOG) as Array<
    [AdAddonId, AdAddonFulfillmentStatus]
  >;
  return {
    bookingId,
    addons: entries.map(([addonId, fulfillmentStatus]) => mapAdminAdAddonRow(addonId, fulfillmentStatus)),
  };
}