import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import cron from "node-cron";
import { sanitizeClientRecovery } from "./lib/clientSafeErrors.js";
import { allowedOriginsSet, CORS_ALLOWED_HEADERS } from "./corsPolicy.js";
import { AD_VISIBLE_SLOT_COUNT, config, HttpError, REFERRAL_VEST_BONUS_USDC, supabase } from "./config.js";
import accountRouter from "./routes/account.js";
import authCherryRouter from "./routes/authCherry.js";
import activityRouter from "./routes/activity.js";
import leaderboardRouter from "./routes/leaderboard.js";
import referralsRouter from "./routes/referrals.js";
import adminRouter from "./routes/admin.js";
import adminPublicRouter from "./routes/adminPublic.js";
import adsRouter from "./routes/ads.js";
import clickLinksRouter from "./routes/clickLinks.js";
import eligibilityRouter from "./routes/eligibility.js";
import eligibilityCherryRouter from "./routes/eligibilityCherry.js";
import campaignsRouter from "./routes/campaigns.js";
import foundersRouter from "./routes/founders.js";
import projectsRouter from "./routes/projects.js";
import reputationRouter from "./routes/reputation.js";
import notificationsRouter from "./routes/notifications.js";
import payoutsRouter from "./routes/payouts.js";
import bountiesRouter, { bountySubmitHandler } from "./routes/bounties.js";
import raidsRouter from "./routes/raids.js";
import metaRouter from "./routes/meta.js";
import homeRouter from "./routes/home.js";
import socialRouter from "./routes/social.js";
import rhiveRouter from "./routes/rhive.js";
import earlyAdoptersRouter from "./routes/earlyAdopters.js";
import webhooksEarlyAdoptersRouter from "./routes/webhooksEarlyAdopters.js";
import webhooksTelegramRouter from "./routes/webhooksTelegram.js";
import callersRouter from "./routes/callers.js";
import { maybeRunCallerPriceRefresh, runCallerRepairPass } from "./services/callerPriceCron.js";
import { requireUser } from "./middleware/auth.js";
import { adminLimiter, bountiesSubmitLimiter } from "./middleware/rateLimits.js";
import { readEscrowUsdcBalance, readOwedObligationsUsdc } from "./services/escrow.js";
import { broadcastPendingBuybackReceipts } from "./services/rhiveBuybackBroadcast.js";

const allowedOrigins = allowedOriginsSet();

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(
  helmet({
    // JSON API only; browsers should not treat Render as an HTML app origin.
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);
app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      if (allowedOrigins.has(origin)) return callback(null, true);
      callback(new Error("Origin is not allowed"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [...CORS_ALLOWED_HEADERS],
    exposedHeaders: ["Content-Type"],
  }),
);
app.use(express.json({ limit: "32kb" }));
app.use(
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests" },
  }),
);

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

app.use("/api", metaRouter);
app.use("/api/auth", authCherryRouter);
app.use("/api/home", homeRouter);
app.use("/api/account", accountRouter);
app.use("/api/activity", activityRouter);
app.use("/api/leaderboard", leaderboardRouter);
app.use("/api/referrals", referralsRouter);
app.use("/api/campaigns", campaignsRouter);
app.post("/api/verify", requireUser, bountiesSubmitLimiter, bountySubmitHandler);
app.post("/verify", requireUser, bountiesSubmitLimiter, bountySubmitHandler);
app.use("/api/bounties", bountiesRouter);
app.use("/api/raids", raidsRouter);
app.use("/api/eligibility/cherry", eligibilityCherryRouter);
app.use("/api/eligibility", eligibilityRouter);
app.use("/api/founders", foundersRouter);
app.use("/api/notifications", notificationsRouter);
app.use("/api/social", socialRouter);
app.use("/api/payouts", payoutsRouter);
app.use("/api/ads", adsRouter);
app.use("/api/reputation", reputationRouter);
app.use("/api/rhive", rhiveRouter);
app.use("/api/callers", callersRouter);
app.use("/api/early-adopters", earlyAdoptersRouter);
app.use("/api/webhooks/early-adopters", webhooksEarlyAdoptersRouter);
app.use("/api/webhooks/telegram", webhooksTelegramRouter);
app.use("/api/projects", projectsRouter);
app.use("/api/click-links", clickLinksRouter);
app.use("/api/admin", adminPublicRouter);
app.use("/api/admin", adminLimiter, adminRouter);

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (error instanceof HttpError) {
    if (!res.headersSent) {
      const body: { error: string; code?: string; recovery?: Record<string, unknown> } = {
        error: error.message,
      };
      if (error.details && typeof error.details === "object" && !Array.isArray(error.details)) {
        const d = error.details as Record<string, unknown>;
        if (typeof d.code === "string") body.code = d.code;
      }
      const recovery = sanitizeClientRecovery(error.details);
      if (recovery) body.recovery = recovery;
      res.status(error.status).json(body);
    }
    return;
  }
  if (error instanceof Error && error.message === "Origin is not allowed") {
    if (!res.headersSent) res.status(403).json({ error: "Forbidden" });
    return;
  }
  console.error("[http] unhandled", error);
  if (!res.headersSent) res.status(500).json({ error: "Something went wrong" });
});

async function releaseVestedRaids(): Promise<number> {
  const now = new Date().toISOString();
  const due = await supabase
    .from("submissions")
    .select("id")
    .eq("status", "verified")
    .eq("vested", false)
    .lte("vests_at", now)
    .order("vests_at", { ascending: true });
  if (due.error) throw new Error(due.error.message);

  let released = 0;
  for (const row of due.data ?? []) {
    const result = await supabase.rpc("release_vested_submission", {
      p_submission_id: row.id,
      p_referral_bonus: REFERRAL_VEST_BONUS_USDC,
    });
    if (result.error) {
      console.error(`[cron] vest ${row.id} failed: ${result.error.message}`);
      continue;
    }
    if (result.data === true) released += 1;
  }
  return released;
}

async function releaseExpiredAdReservations(): Promise<number> {
  const released = await supabase.rpc("release_expired_ad_reservations");
  if (released.error) throw new Error(released.error.message);
  return Number(released.data ?? 0);
}

async function countActiveAds(): Promise<number> {
  const active = await supabase.from("ad_banner_bookings").select("id", { count: "exact", head: true }).eq("status", "active");
  if (active.error) throw new Error(active.error.message);
  return active.count ?? 0;
}

async function rotateAdBanners(): Promise<{ completed: number; promoted: number }> {
  const now = new Date().toISOString();
  const completed = await supabase
    .from("ad_banner_bookings")
    .update({ status: "completed" })
    .eq("status", "active")
    .lte("ends_at", now)
    .select("id");
  if (completed.error) throw new Error(completed.error.message);

  let promoted = 0;
  for (let step = 0; step < AD_VISIBLE_SLOT_COUNT; step += 1) {
    const activeCount = await countActiveAds();
    if (activeCount >= AD_VISIBLE_SLOT_COUNT) break;

    const next = await supabase
      .from("ad_banner_bookings")
      .select("id")
      .in("status", ["queued", "scheduled"])
      .lte("starts_at", now)
      .order("starts_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (next.error) throw new Error(next.error.message);
    if (!next.data) break;

    const move = await supabase
      .from("ad_banner_bookings")
      .update({ status: "active" })
      .eq("id", next.data.id)
      .in("status", ["queued", "scheduled"])
      .select("id");
    if (move.error) throw new Error(move.error.message);
    if (move.data?.length) {
      promoted += 1;
      for (const row of move.data) {
        const { runAdBannerGoLivePromos } = await import("./services/adBannerPromo.js");
        void runAdBannerGoLivePromos(row.id as string).catch((error) =>
          console.error("[cron] ad go-live promos failed", error),
        );
      }
    }
  }

  return { completed: completed.data?.length ?? 0, promoted };
}

async function expireCampaigns(): Promise<number> {
  const expired = await supabase
    .from("campaigns")
    .update({ status: "expired" })
    .eq("status", "active")
    .lte("ends_at", new Date().toISOString())
    .select("id");
  if (expired.error) throw new Error(expired.error.message);
  return expired.data?.length ?? 0;
}

const SOLVENCY_TELEGRAM_COOLDOWN_MS = 60 * 60 * 1000;
let lastSolvencyTelegramAt = 0;

async function checkEscrowSolvency(): Promise<void> {
  try {
    const [balance, owed] = await Promise.all([readEscrowUsdcBalance(), readOwedObligationsUsdc()]);
    if (balance + 0.000001 >= owed) return;

    console.error(
      `[solvency] UNDERFUNDED on-chain=${balance.toFixed(6)} USDC obligations=${owed.toFixed(6)} USDC escrow=${config.ESCROW_WALLET_ADDRESS}`,
    );

    if (!config.ADMIN_TELEGRAM_CHAT_ID) {
      console.error("[solvency] Set ADMIN_TELEGRAM_CHAT_ID on Render for Telegram alerts");
      return;
    }

    const now = Date.now();
    if (now - lastSolvencyTelegramAt < SOLVENCY_TELEGRAM_COOLDOWN_MS) return;
    lastSolvencyTelegramAt = now;

    const text = [
      "URGENT: RaidHive escrow is underfunded.",
      `On-chain balance: ${balance.toFixed(2)} USDC`,
      `Recorded obligations: ${owed.toFixed(2)} USDC`,
      `Escrow: ${config.ESCROW_WALLET_ADDRESS}`,
    ].join("\n");
    const response = await fetch(`https://api.telegram.org/bot${config.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: config.ADMIN_TELEGRAM_CHAT_ID, text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) console.error(`[cron] solvency alert failed: HTTP ${response.status}`);
  } catch (error) {
    const hint =
      error instanceof Error && /403|Helius RPC/i.test(error.message)
        ? " (API still works; fix HELIUS_API_KEY on Render — https://dashboard.helius.dev → API Keys → mainnet)"
        : "";
    console.error(`[cron] solvency check failed${hint}`, error);
  }
}

let maintenanceRunning = false;
async function runMaintenance(): Promise<void> {
  if (maintenanceRunning) return;
  maintenanceRunning = true;
  try {
    const vested = await releaseVestedRaids();
    const reservations = await releaseExpiredAdReservations();
    const ads = await rotateAdBanners();
    const expired = await expireCampaigns();
    const { expireEaSubscriptions, processEaGhostInvites } = await import("./services/earlyAdoptersCron.js");
    const eaExpired = await expireEaSubscriptions();
    const eaGhosts = await processEaGhostInvites();
    await checkEscrowSolvency();
    if (vested || reservations || ads.completed || ads.promoted || expired || eaExpired || eaGhosts) {
      console.log(
        `[cron] vested ${vested}, reservations released ${reservations}, ads completed ${ads.completed}, ads promoted ${ads.promoted}, campaigns expired ${expired}, ea subs expired ${eaExpired}, ea ghosts ${eaGhosts}`,
      );
    }

    /** Caller prices moved to their own schedule (callerPricePass below, CALLER_PRICE_REFRESH_MINUTES). */
  } catch (error) {
    console.error("[cron] maintenance failed", error);
  } finally {
    maintenanceRunning = false;
  }
}

const maintenance = cron.schedule("*/5 * * * *", () => {
  void runMaintenance();
});

/** no-birdeye: caller price/peak refresh — checked every minute, runs every CALLER_PRICE_REFRESH_MINUTES (default 15). */
const callerPricePass = cron.schedule("* * * * *", () => {
  void maybeRunCallerPriceRefresh();
});

/** Sunday 21:00 UTC — weekly $RHIVE buyback & burn channel post (pending receipts). */
const weeklyBuybackBroadcast = cron.schedule("0 21 * * 0", () => {
  void broadcastPendingBuybackReceipts()
    .then((count) => {
      if (count > 0) console.log(`[cron] rhive buyback broadcasts sent: ${count}`);
    })
    .catch((error) => console.error("[cron] rhive buyback broadcast failed", error));
});

const server = app.listen(config.PORT, () => {
  console.log(`[raidhive] listening on ${config.PORT}`);

  if (process.env.CALLER_REPAIR_POOL_MC === "true") {
    const maxAgeDays = Number(process.env.CALLER_RECONCILE_MAX_DAYS ?? 365);
    console.warn(
      "[callers] CALLER_REPAIR_POOL_MC=true — one-shot chart backfill only; remove env after repair completes",
    );
    console.log("[callers] CALLER_REPAIR_POOL_MC=true — starting repair reconcile in background");
    void runCallerRepairPass(maxAgeDays)
      .then((result) => console.log("[callers] repair reconcile complete", JSON.stringify(result)))
      .catch((error) => console.error("[callers] repair reconcile failed", error));
  }
});

function shutdown(): void {
  maintenance.stop();
  callerPricePass.stop();
  weeklyBuybackBroadcast.stop();
  server.close(() => process.exit(0));
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);