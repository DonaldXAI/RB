import { Router } from "express";
import { config, HttpError } from "../config.js";
import { telegramSupportWebhookLimiter } from "../middleware/rateLimits.js";
import { handleTelegramSupportUpdate, markTelegramUpdateProcessed } from "../services/telegramSupportBot.js";

const router = Router();

function verifyTelegramSecret(header: string | undefined): void {
  const secret = config.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new HttpError(503, "Telegram webhook secret is not configured");
    }
    return;
  }
  if (header !== secret) throw new HttpError(401, "Unauthorized");
}

router.post("/", telegramSupportWebhookLimiter, async (req, res, next) => {
  try {
    verifyTelegramSecret(req.get("x-telegram-bot-api-secret-token") ?? undefined);
    const update = req.body as { update_id?: number };
    if (typeof update?.update_id !== "number") {
      res.json({ ok: true });
      return;
    }

    const isNew = await markTelegramUpdateProcessed(update.update_id);
    if (!isNew) {
      res.json({ ok: true, duplicate: true });
      return;
    }

    await handleTelegramSupportUpdate(req.body);

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

export default router;