import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import {
  AD_DURATION_HOURS,
  AD_PRICE_USDC,
  AD_QUEUE_SLOT_COUNT,
  AD_SCHEDULE_DAYS,
  AD_STARTS_PER_DAY,
  AD_VISIBLE_SLOT_COUNT,
  config,
  HttpError,
  parseBody,
  parseParams,
  supabase,
  throwDb,
} from "../config.js";
import {
  adAddonCatalogList,
  adAddonsSubtotalUsdc,
  AD_BANNER_BOOKING_STATUSES,
  addonQuoteLines,
  enrichAdBookingRow,
  initialAddonFulfillment,
  maxAdAddonsUsdc,
  maxAdListTotalUsdc,
  parseAdAddonIds,
} from "../lib/adAddons.js";
import { padAdSections } from "../lib/adSlots.js";
import {
  addUtcDays,
  assertAdStartDateInWindow,
  buildAdAvailability,
  countBookingsForDay,
  midnightUtcIso,
  parseAdStartDateUtc,
  adScheduleWindowUtc,
  toAdDayAvailability,
} from "../lib/adScheduling.js";
import { afterAdBannerBooked } from "../services/adBannerPromo.js";
import { currentUser, requireUser } from "../middleware/auth.js";
import { adsActionLimiter, adsBookLimiter } from "../middleware/rateLimits.js";
import { rhiveAdPriceUsdc } from "../lib/rhiveTier.js";
import { verifyUsdcTransfer } from "../services/helius.js";
import { getRhivePerksContext } from "../services/rhiveProfile.js";

const router = Router();

const httpsUrl = z
  .string()
  .url()
  .max(2048)
  .refine((value) => value.startsWith("https://"), "URL must use https");

const txSignature = z.string().trim().regex(/^[1-9A-HJ-NP-Za-km-z]{64,128}$/);
const bookingId = z.string().uuid();

const publicAdColumns =
  "id, user_id, headline, image_url, target_url, status, starts_on, starts_at, ends_at, impressions, clicks, expires_at, created_at, price_usdc, addons, addon_fulfillment";

const startDateBody = z.object({
  startDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "startDate must be YYYY-MM-DD (UTC)"),
});

async function loadAdScheduleRows(): Promise<
  Array<{ starts_on: string | null; status: string; expires_at: string | null }>
> {
  const window = adScheduleWindowUtc();
  const rows = await supabase
    .from("ad_banner_bookings")
    .select("starts_on, status, expires_at")
    .gte("starts_on", window.today)
    .lte("starts_on", window.lastDate);
  if (rows.error) throwDb(rows.error, "load ad schedule");
  return (rows.data ?? []) as Array<{ starts_on: string | null; status: string; expires_at: string | null }>;
}

type AdRow = Record<string, unknown>;

async function adListPriceForUser(
  userId: string,
): Promise<{ tier: string; priceUsdc: number; listPriceUsdc: number; rhivePerksActive: boolean }> {
  const ctx = await getRhivePerksContext(userId);
  const priceUsdc = ctx.perksActive && ctx.activeTier ? rhiveAdPriceUsdc(AD_PRICE_USDC, ctx.activeTier) : AD_PRICE_USDC;
  return {
    tier: ctx.snapshot?.tier ?? "starter",
    priceUsdc,
    listPriceUsdc: AD_PRICE_USDC,
    rhivePerksActive: ctx.perksActive,
  };
}

async function adBookingQuote(userId: string, addonIds: ReturnType<typeof parseAdAddonIds>) {
  const base = await adListPriceForUser(userId);
  const addonsUsdc = adAddonsSubtotalUsdc(addonIds);
  return {
    ...base,
    bannerUsdc: base.priceUsdc,
    addonsUsdc,
    totalUsdc: base.priceUsdc + addonsUsdc,
    addons: addonQuoteLines(addonIds),
  };
}

/** Homepage strip + slot grid (same payload). Prefer GET /api/ads/slots; /addons/slots is an alias for Lovable. */
async function respondAdSlots(_req: Request, res: Response, next: NextFunction) {
  try {
    const active = await supabase
      .from("ad_banner_bookings")
      .select(publicAdColumns)
      .eq("status", "active")
      .order("starts_at", { ascending: true })
      .limit(AD_VISIBLE_SLOT_COUNT);
    if (active.error) throwDb(active.error, "load active ads");

    const queued = await supabase
      .from("ad_banner_bookings")
      .select(publicAdColumns)
      .eq("status", "queued")
      .order("starts_at", { ascending: true })
      .limit(AD_QUEUE_SLOT_COUNT);
    if (queued.error) throwDb(queued.error, "load queued ads");

    const visibleRows = (active.data ?? []) as AdRow[];
    const queueRows = (queued.data ?? []) as AdRow[];
    const padded = padAdSections(visibleRows, queueRows);

    res.json({
      ok: true,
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
      /** @deprecated use visible + queue */
      active: visibleRows[0] ?? null,
      filledCount: padded.slots.filter(Boolean).length,
    });
  } catch (error) {
    next(error);
  }
}

router.get("/addons/slots", respondAdSlots);

router.get("/addons", (_req, res) => {
  res.json({
    ok: true,
    baseBannerUsdc: AD_PRICE_USDC,
    maxAddonsUsdc: maxAdAddonsUsdc(),
    maxListTotalUsdc: maxAdListTotalUsdc(),
    durationHours: AD_DURATION_HOURS,
    addons: adAddonCatalogList(),
    bookingStatuses: AD_BANNER_BOOKING_STATUSES,
    note: "Gold $RHIVE perks discount the base banner only, not add-ons. Pin add-ons are toggles under each spotlight (+$50 Telegram, +$100 X).",
    clientValidation:
      "Do not hardcode max totals in the frontend. Use totalUsdc from POST /api/ads/reserve (or book) as the exact USDC to pay.",
  });
});

router.get("/availability", async (_req, res, next) => {
  try {
    const window = adScheduleWindowUtc();
    const rows = await loadAdScheduleRows();
    const days = [];
    for (let i = 0; i < AD_SCHEDULE_DAYS; i += 1) {
      const date = addUtcDays(window.today, i);
      const booked = countBookingsForDay(rows, date);
      days.push(toAdDayAvailability(date, booked));
    }
    const summary = buildAdAvailability(days, window.today);
    res.json({
      ok: true,
      timezone: "UTC",
      today: window.today,
      lastDate: window.lastDate,
      maxDaysAhead: AD_SCHEDULE_DAYS,
      startsPerDay: AD_STARTS_PER_DAY,
      bannerStartsAtUtc: "00:00",
      holdMinutes: 15,
      ...summary,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/slots", respondAdSlots);

router.get("/my-ads", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const rows = await supabase
      .from("ad_banner_bookings")
      .select(publicAdColumns + ", tx_signature")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });
    if (rows.error) throwDb(rows.error, "load my ads");
    const ads = (rows.data ?? []).map((row) => enrichAdBookingRow(row as unknown as AdRow));
    res.json({ ok: true, ads, bookingStatuses: AD_BANNER_BOOKING_STATUSES });
  } catch (error) {
    next(error);
  }
});

router.get("/reservations/current", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const row = await supabase
      .from("ad_banner_bookings")
      .select(publicAdColumns)
      .eq("user_id", user.id)
      .eq("status", "reserved")
      .order("expires_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load ad reservation");
    res.json({ ok: true, reservation: row.data });
  } catch (error) {
    next(error);
  }
});

router.delete("/reservations/:id", requireUser, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const id = parseParams(bookingId, req.params.id);
    const updated = await supabase
      .from("ad_banner_bookings")
      .update({ status: "expired" })
      .eq("id", id)
      .eq("user_id", user.id)
      .eq("status", "reserved")
      .select("id, status")
      .maybeSingle();
    if (updated.error) throwDb(updated.error, "cancel ad reservation");
    if (!updated.data) throw new HttpError(404, "Ad reservation not found");
    res.json({ ok: true, reservation: updated.data });
  } catch (error) {
    next(error);
  }
});

router.post("/reserve", requireUser, adsBookLimiter, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const reserveBody = parseBody(
      startDateBody
        .extend({ addons: z.array(z.string().trim().min(1)).max(8).optional() })
        .strict(),
      req.body ?? {},
    );
    const startDate = parseAdStartDateUtc(reserveBody.startDate);
    assertAdStartDateInWindow(startDate);
    const addonIds = parseAdAddonIds(reserveBody.addons);

    const reserved = await supabase.rpc("reserve_ad_banner_slot", {
      p_user_id: user.id,
      p_start_date: startDate,
    });
    if (reserved.error) throwDb(reserved.error, "reserve ad");

    const row = await supabase
      .from("ad_banner_bookings")
      .select("id, status, expires_at, starts_on, starts_at, ends_at")
      .eq("id", reserved.data as string)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load reservation");

    const quote = await adBookingQuote(user.id, addonIds);
    res.status(201).json({
      ok: true,
      reservation: row.data,
      startDate,
      startsAtUtc: midnightUtcIso(startDate),
      priceUsdc: quote.totalUsdc,
      bannerUsdc: quote.bannerUsdc,
      addonsUsdc: quote.addonsUsdc,
      totalUsdc: quote.totalUsdc,
      addons: quote.addons,
      listPriceUsdc: quote.listPriceUsdc,
      rhiveTier: quote.tier,
      durationHours: AD_DURATION_HOURS,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/clicks", adsActionLimiter, async (req, res, next) => {
  try {
    const body = parseBody(
      z
        .object({
          id: bookingId.optional(),
          bookingId: bookingId.optional(),
        })
        .refine((value) => Boolean(value.id ?? value.bookingId), { message: "id is required" }),
      req.body,
    );
    const id = (body.bookingId ?? body.id)!;
    const bumped = await supabase.rpc("bump_ad_stat", { p_id: id, p_field: "clicks" });
    if (bumped.error) throwDb(bumped.error, "count click");
    res.json({ ok: true, clicks: bumped.data });
  } catch (error) {
    next(error);
  }
});

router.post("/book", requireUser, adsBookLimiter, async (req, res, next) => {
  try {
    const user = currentUser(req);
    const body = parseBody(
      startDateBody
        .extend({
          reservationId: bookingId,
          headline: z.string().trim().min(1).max(80),
          imageUrl: httpsUrl,
          targetUrl: httpsUrl,
          txSignature,
          addons: z.array(z.string().trim().min(1)).max(8).optional(),
        })
        .strict(),
      req.body,
    );

    const startDate = parseAdStartDateUtc(body.startDate);
    assertAdStartDateInWindow(startDate);
    const addonIds = parseAdAddonIds(body.addons);
    const quote = await adBookingQuote(user.id, addonIds);

    const used = await supabase.from("used_transactions").select("signature").eq("signature", body.txSignature).maybeSingle();
    if (used.error) throwDb(used.error, "check ad transaction");
    if (used.data) throw new HttpError(409, "Transaction signature was already used");

    const transfer = await verifyUsdcTransfer(body.txSignature, [
      { destinationWallet: config.REVENUE_WALLET_ADDRESS, minAmountUsdc: quote.totalUsdc },
    ]);
    if (!transfer.verified) throw new HttpError(400, "Ad payment could not be verified");

    const booked = await supabase.rpc("confirm_ad_banner_booking", {
      p_reservation_id: body.reservationId,
      p_user_id: user.id,
      p_headline: body.headline,
      p_image_url: body.imageUrl,
      p_target_url: body.targetUrl,
      p_tx_signature: body.txSignature,
      p_price_usdc: quote.totalUsdc,
      p_addons: addonIds,
      p_addon_fulfillment: initialAddonFulfillment(addonIds),
      p_start_date: startDate,
    });
    if (booked.error) throwDb(booked.error, "book ad");

    const row = await supabase
      .from("ad_banner_bookings")
      .select(publicAdColumns + ", tx_signature")
      .eq("id", booked.data as string)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load ad booking");

    const bookingRow = row.data ? enrichAdBookingRow(row.data as unknown as AdRow) : null;
    if (bookingRow?.id && bookingRow.status) {
      void afterAdBannerBooked(String(bookingRow.id), String(bookingRow.status)).catch((error) =>
        console.error("[ads] add-on promos failed", error),
      );
    }

    res.status(201).json({
      ok: true,
      booking: bookingRow,
      bookingStatuses: AD_BANNER_BOOKING_STATUSES,
      uiPhase: bookingRow?.uiPhase ?? "unknown",
      startDate,
      startsAtUtc: midnightUtcIso(startDate),
      bannerUsdc: quote.bannerUsdc,
      addonsUsdc: quote.addonsUsdc,
      totalUsdc: quote.totalUsdc,
      priceUsdc: quote.totalUsdc,
      durationHours: AD_DURATION_HOURS,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/:id/click", adsActionLimiter, async (req, res, next) => {
  try {
    const id = parseParams(bookingId, req.params.id);
    const row = await supabase
      .from("ad_banner_bookings")
      .select("id, target_url, status")
      .eq("id", id)
      .maybeSingle();
    if (row.error) throwDb(row.error, "load ad");
    if (!row.data?.target_url) throw new HttpError(404, "Ad not found");
    const bumped = await supabase.rpc("bump_ad_stat", { p_id: id, p_field: "clicks" });
    if (bumped.error) throwDb(bumped.error, "count click");
    res.json({ ok: true, url: row.data.target_url, targetUrl: row.data.target_url, clicks: bumped.data });
  } catch (error) {
    next(error);
  }
});

router.post("/:id/impression", adsActionLimiter, async (req, res, next) => {
  try {
    const id = parseParams(bookingId, req.params.id);
    const bumped = await supabase.rpc("bump_ad_stat", { p_id: id, p_field: "impressions" });
    if (bumped.error) throwDb(bumped.error, "count impression");
    res.json({ ok: true, impressions: bumped.data });
  } catch (error) {
    next(error);
  }
});

router.post("/:id/click", adsActionLimiter, async (req, res, next) => {
  try {
    const id = parseParams(bookingId, req.params.id);
    const bumped = await supabase.rpc("bump_ad_stat", { p_id: id, p_field: "clicks" });
    if (bumped.error) throwDb(bumped.error, "count click");
    res.json({ ok: true, clicks: bumped.data });
  } catch (error) {
    next(error);
  }
});

export default router;