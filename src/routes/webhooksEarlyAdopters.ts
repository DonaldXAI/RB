import { Router } from "express";
import { z } from "zod";
import { HttpError, parseBody, supabase, throwDb } from "../config.js";
import {
  confirmSubscriptionPayment,
  hashWebhookEventKey,
  verifyEaWebhookSecret,
} from "../services/earlyAdoptersSubscription.js";
import { eaWebhookLimiter } from "../middleware/rateLimits.js";

const router = Router();

const bodySchema = z
  .object({
    publicRef: z.string().min(1),
    txSignature: z.string().min(32),
    founderId: z.string().uuid(),
  })
  .strict();

/** Dedicated Early Adopters webhook — does not touch campaign deposit handlers. */
router.post("/", eaWebhookLimiter, async (req, res, next) => {
  try {
    if (!verifyEaWebhookSecret(req.header("authorization")?.replace(/^Bearer\s+/i, ""))) {
      throw new HttpError(401, "Unauthorized");
    }
    const body = parseBody(bodySchema, req.body);
    const eventKey = hashWebhookEventKey(`${body.publicRef}:${body.txSignature}`);
    const seen = await supabase.from("ea_webhook_events").select("id").eq("event_key", eventKey).maybeSingle();
    if (seen.error) throwDb(seen.error, "ea webhook idempotency");
    if (seen.data) {
      res.json({ ok: true, duplicate: true });
      return;
    }

    const result = await confirmSubscriptionPayment({
      founderId: body.founderId,
      publicRef: body.publicRef,
      txSignature: body.txSignature,
    });

    await supabase.from("ea_webhook_events").insert({
      provider: "early_adopters",
      event_key: eventKey,
      payload: body,
    });

    res.json(result);
  } catch (error) {
    next(error);
  }
});

export default router;