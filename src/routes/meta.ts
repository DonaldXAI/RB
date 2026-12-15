import { Router } from "express";
import { routeManifestForResponse } from "../apiManifest.js";
import { config } from "../config.js";
import { CORS_ALLOWED_HEADERS, listAllowedOrigins } from "../corsPolicy.js";

const router = Router();

/** Public brand links (single source of truth with Render OFFICIAL_X_USERNAME). */
router.get("/support", (_req, res) => {
  const bot = config.TELEGRAM_BOT_USERNAME;
  const startParam = "support";
  res.json({
    ok: true,
    telegramBotUsername: bot ?? null,
    telegramDeepLink: bot ? `https://t.me/${bot}?start=${startParam}` : null,
    startParam,
    announcementsChannelId: config.TELEGRAM_CHANNEL_ID ?? null,
    announcementsChannelUsername: config.TELEGRAM_CHANNEL_USERNAME ?? null,
    announcementsChannelUrl: config.TELEGRAM_CHANNEL_USERNAME
      ? `https://t.me/${config.TELEGRAM_CHANNEL_USERNAME}`
      : null,
    disclaimer: "Never share seed phrases or private keys in support messages.",
  });
});

router.get("/social", (_req, res) => {
  const handle = config.OFFICIAL_X_USERNAME;
  res.json({
    ok: true,
    officialXUsername: handle,
    officialXUrl: `https://x.com/${handle}`,
  });
});

/** Lets the frontend confirm deployed API routes (e.g. after Railway deploy). */
router.get("/", (_req, res) => {
  const manifest = routeManifestForResponse();
  res.json({
    ok: true,
    service: "raidhive-backend",
    cors: {
      allowedOrigins: listAllowedOrigins(),
      allowedHeaders: [...CORS_ALLOWED_HEADERS],
    },
    routes: manifest.routes,
    routeManifestPublic: manifest.routeManifestPublic,
  });
});

export default router;