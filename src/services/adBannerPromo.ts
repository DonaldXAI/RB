import { config, supabase, throwDb } from "../config.js";
import {
  type AdAddonFulfillmentMap,
  type AdAddonId,
  AD_ADDON_CATALOG,
  parseAdAddonIds,
} from "../lib/adAddons.js";
import { promoTickerFromHeadline, sponsorAdKeyboard } from "../lib/telegramKeyboards.js";
import { pinTelegramChannelMessage, sendTelegramChannelMessage } from "./telegramBroadcast.js";

type AdBookingRow = {
  id: string;
  headline: string | null;
  image_url: string | null;
  target_url: string | null;
  status: string;
  starts_at: string;
  ends_at: string;
  addons: unknown;
  addon_fulfillment: unknown;
  tg_channel_promo_at: string | null;
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function addonIds(row: AdBookingRow): AdAddonId[] {
  try {
    return parseAdAddonIds(row.addons ?? []);
  } catch {
    return [];
  }
}

function fulfillmentMap(row: AdBookingRow): AdAddonFulfillmentMap & { promoXUrl?: string } {
  const raw = row.addon_fulfillment;
  if (!raw || typeof raw !== "object") return {};
  return raw as AdAddonFulfillmentMap & { promoXUrl?: string };
}

async function saveFulfillment(bookingId: string, map: AdAddonFulfillmentMap): Promise<void> {
  const updated = await supabase.from("ad_banner_bookings").update({ addon_fulfillment: map }).eq("id", bookingId);
  if (updated.error) throwDb(updated.error, "save ad addon fulfillment");
}

async function notifyAdminManualFulfillment(row: AdBookingRow, ids: AdAddonId[]): Promise<void> {
  const manual = ids.filter((id) => AD_ADDON_CATALOG[id].fulfillment === "manual");
  if (!manual.length) return;
  const chatId = config.ADMIN_TELEGRAM_CHAT_ID;
  if (!chatId) {
    console.warn("[ad-promo] ADMIN_TELEGRAM_CHAT_ID unset; manual add-on alert skipped");
    return;
  }
  const headline = (row.headline ?? "Homepage ad").trim();
  const lines = [
    "<b>Ad banner add-ons need fulfillment</b>",
    "",
    `Booking: <code>${escapeHtml(row.id)}</code>`,
    `Headline: ${escapeHtml(headline)}`,
    `Link: ${escapeHtml(row.target_url ?? "")}`,
    "",
    "Pending:",
    ...manual.map((id) => `• ${escapeHtml(AD_ADDON_CATALOG[id].label)} (${id})`),
  ];
  try {
    await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML" }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    console.error("[ad-promo] admin notify failed", error);
  }
}

/** Run when a booking becomes live on the homepage (active), including queue promotion. */
export async function runAdBannerGoLivePromos(bookingId: string): Promise<void> {
  const row = await supabase
    .from("ad_banner_bookings")
    .select(
      "id, headline, image_url, target_url, status, starts_at, ends_at, addons, addon_fulfillment, tg_channel_promo_at",
    )
    .eq("id", bookingId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load ad for promos");
  if (!row.data || row.data.status !== "active") return;

  const booking = row.data as AdBookingRow;
  const ids = addonIds(booking);
  if (!ids.length) return;

  const fulfillment = { ...fulfillmentMap(booking) };

  const wantsTelegram = ids.includes("telegram_channel_boost");
  const wantsPin = ids.includes("telegram_pin");

  if (wantsTelegram && !booking.tg_channel_promo_at) {
    const claimed = await supabase
      .from("ad_banner_bookings")
      .update({ tg_channel_promo_at: new Date().toISOString() })
      .eq("id", bookingId)
      .is("tg_channel_promo_at", null)
      .select("id")
      .maybeSingle();
    if (claimed.error) {
      const msg = claimed.error.message.toLowerCase();
      if (msg.includes("tg_channel_promo_at") && msg.includes("does not exist")) {
        console.warn("[ad-promo] run sql/ad_banner_addons.sql for tg_channel_promo_at");
        return;
      }
      throwDb(claimed.error, "claim telegram ad promo");
    }
    if (claimed.data) {
      const headlineRaw = (booking.headline ?? "Sponsored project").trim();
      const title = escapeHtml(headlineRaw);
      const ticker = escapeHtml(promoTickerFromHeadline(headlineRaw));
      const target = booking.target_url?.trim() ?? "";
      const promoXUrl = fulfillment.promoXUrl?.trim();
      const text = [
        "<b>Homepage spotlight</b> <i>(sponsored)</i>",
        "",
        `<b>${ticker}</b> · <b>${title}</b>`,
        target ? `→ ${escapeHtml(target)}` : "",
        "",
        "Live now on raidhive.xyz homepage banners.",
      ]
        .filter(Boolean)
        .join("\n");

      const sent = await sendTelegramChannelMessage(text, {
        buttons: sponsorAdKeyboard({
          headline: headlineRaw,
          websiteUrl: target || null,
          xUrl: promoXUrl ?? null,
        }),
      });

      if (sent.ok) {
        fulfillment.telegram_channel_boost = "completed";
        if (wantsPin && sent.messageId !== undefined) {
          const pinned = await pinTelegramChannelMessage(sent.messageId);
          fulfillment.telegram_pin = pinned ? "completed" : "pending";
        } else if (wantsPin) {
          fulfillment.telegram_pin = "pending";
        }
      } else {
        fulfillment.telegram_channel_boost = "pending";
      }
    }
  }

  for (const id of ids) {
    if (AD_ADDON_CATALOG[id].fulfillment === "manual" && fulfillment[id] !== "completed") {
      fulfillment[id] = fulfillment[id] ?? "pending";
    }
  }

  await saveFulfillment(bookingId, fulfillment);
  await notifyAdminManualFulfillment(booking, ids);
}

export async function afterAdBannerBooked(bookingId: string, status: string): Promise<void> {
  if (status === "active") {
    await runAdBannerGoLivePromos(bookingId);
    return;
  }
  if (status === "queued" || status === "scheduled") {
    const row = await supabase
      .from("ad_banner_bookings")
      .select("id, headline, target_url, addons, addon_fulfillment, status")
      .eq("id", bookingId)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load queued ad");
    if (row.data) await notifyAdminManualFulfillment(row.data as AdBookingRow, addonIds(row.data as AdBookingRow));
  }
}