import { Router } from "express";
import { config, HttpError, supabase } from "../config.js";
import { cherryAuthLimiter } from "../middleware/rateLimits.js";
import { exchangeCherryLaunchToken } from "../services/cherryAuth.js";

const router = Router();

/**
 * POST /api/auth/cherry
 * Authorization: Bearer <Cherry launch token>
 *
 * Success (Part B contract):
 * { ok: true, session: { access_token, refresh_token, expires_at }, profileId, xLinked }
 *
 * Never logs or stores the launch token.
 */
router.post("/cherry", cherryAuthLimiter, async (req, res, next) => {
  try {
    const header = req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    if (!token) {
      res.status(401).json({ error: "TOKEN_INVALID" });
      return;
    }

    const appId = config.CHERRY_APP_ID?.trim() ?? "";
    if (!appId) {
      res.status(503).json({ error: "Cherry auth is not configured" });
      return;
    }

    const payload = await exchangeCherryLaunchToken(token, { supabase, appId });
    res.json(payload);
  } catch (error) {
    if (error instanceof HttpError) {
      const code =
        error.details && typeof error.details === "object" && !Array.isArray(error.details)
          ? (error.details as { code?: string }).code
          : undefined;
      res.status(error.status).json({ error: code ?? error.message });
      return;
    }
    next(error);
  }
});

export default router;
