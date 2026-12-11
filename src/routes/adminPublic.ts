import { Router } from "express";
import { config } from "../config.js";
import { CORS_ALLOWED_HEADERS } from "../corsPolicy.js";

const router = Router();

const ADMIN_SIGNATURE_TTL_MS = 3 * 60 * 1000;

/** Public — no SIWS. Tells the admin UI how to sign requests (escrow wallet only). */
router.get("/auth/config", (_req, res) => {
  res.json({
    ok: true,
    escrowWallet: config.ESCROW_WALLET_ADDRESS,
    auth: {
      type: "siws",
      ttlMs: ADMIN_SIGNATURE_TTL_MS,
      headers: [
        "x-admin-wallet",
        "x-admin-message",
        "x-admin-message-encoding",
        "x-admin-signature",
        "x-admin-nonce",
        "x-admin-timestamp",
      ],
      messageHeaderEncoding: "base64url",
      corsAllowedHeaders: [...CORS_ALLOWED_HEADERS],
    },
    signInMessageFormat:
      "RaidHive Admin\nNonce: <nonce>\nIssued At: <ISO8601 UTC>\nURI: https://www.raidhive.xyz/admin",
    signInMessageNote:
      "Sign the UTF-8 bytes of this exact string (including newlines). Send x-admin-message as base64url of those bytes, and x-admin-message-encoding: base64url. x-admin-signature is base58 of the 64-byte Ed25519 signature.",
    verifyHint:
      "First signed GET: /api/admin/payouts?status=queued&limit=1 — expect 200 { ok, payouts } or empty list. 403 = wrong wallet; 401 = bad/expired signature.",
  });
});

export default router;