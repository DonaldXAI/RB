import type { NextFunction, Request, Response } from "express";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { adminRequestBinding, readRequestLineFromAdminMessage } from "../lib/adminSignMessage.js";
import { assertWalletAddress, config, HttpError, supabase } from "../config.js";
import { logAdminAuthFailure } from "./audit.js";

const ADMIN_SIGNATURE_TTL_MS = 3 * 60 * 1000;

declare global {
  namespace Express {
    interface Request {
      adminWallet?: string;
    }
  }
}

/** HTTP header values cannot contain newlines — multiline SIWS payloads must be base64url-encoded. */
function readAdminMessage(raw: string, encodingHeader: string | undefined): string {
  const encoding = (encodingHeader ?? "").trim().toLowerCase();
  if (encoding === "base64url") {
    let messageBytes: Buffer;
    try {
      messageBytes = Buffer.from(raw.trim(), "base64url");
    } catch {
      throw new HttpError(401, "Admin message encoding is invalid");
    }
    if (messageBytes.length < 1 || messageBytes.length > 8_000) {
      throw new HttpError(401, "Admin message is too long");
    }
    return new TextDecoder().decode(messageBytes);
  }
  if (raw.includes("\n") || raw.includes("\r")) {
    throw new HttpError(
      401,
      "Admin message must be sent as base64url (set x-admin-message-encoding: base64url)",
    );
  }
  return raw;
}

function readTimestamp(headerValue: string, message: string): number {
  const fromHeader = Date.parse(headerValue.trim());
  if (Number.isFinite(fromHeader)) return fromHeader;

  const labeled = message.match(/Issued At:\s*([^\n]+)/i)?.[1]?.trim();
  const candidate = labeled ?? message.match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/)?.[0];
  const parsed = candidate ? Date.parse(candidate) : Number.NaN;
  if (!Number.isFinite(parsed)) throw new HttpError(401, "Admin request has no valid timestamp");
  return parsed;
}

export async function requireAdmin(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const walletHeader = req.get("x-admin-wallet") ?? "";
    const signature = req.get("x-admin-signature") ?? "";
    const messageHeader = req.get("x-admin-message") ?? "";
    const messageEncoding = req.get("x-admin-message-encoding") ?? undefined;
    const nonce = (req.get("x-admin-nonce") ?? "").trim();
    const timestampHeader = req.get("x-admin-timestamp") ?? "";

    if (!walletHeader || !signature || !messageHeader || !nonce || !timestampHeader) {
      throw new HttpError(401, "Admin signature headers are required");
    }
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(nonce)) throw new HttpError(401, "Admin nonce is invalid");

    const message = readAdminMessage(messageHeader, messageEncoding);
    if (message.length > 8_000) throw new HttpError(401, "Admin message is too long");

    const wallet = assertWalletAddress(walletHeader);
    if (wallet !== config.ESCROW_WALLET_ADDRESS) throw new HttpError(403, "Signer is not the escrow wallet");

    const issuedAt = readTimestamp(timestampHeader, message);
    if (Math.abs(Date.now() - issuedAt) > ADMIN_SIGNATURE_TTL_MS) {
      throw new HttpError(401, "Admin request has expired");
    }

    let signatureBytes: Uint8Array;
    try {
      signatureBytes = bs58.decode(signature);
    } catch {
      throw new HttpError(401, "Admin signature is not valid");
    }
    if (signatureBytes.length !== 64) throw new HttpError(401, "Admin signature is not valid");

    const valid = nacl.sign.detached.verify(
      new TextEncoder().encode(message),
      signatureBytes,
      new PublicKey(wallet).toBytes(),
    );
    if (!valid) throw new HttpError(401, "Admin signature is not valid");

    const expectedRequest = adminRequestBinding(req.method, req.originalUrl);
    const signedRequest = readRequestLineFromAdminMessage(message);
    if (!signedRequest) {
      throw new HttpError(401, "Admin message must include a Request line for this HTTP call");
    }
    if (signedRequest !== expectedRequest) {
      throw new HttpError(401, "Admin signature does not match this request path");
    }

    const seen = await supabase.from("admin_nonces").select("nonce").eq("nonce", nonce).maybeSingle();
    if (seen.error) {
      console.error(`[admin] nonce lookup failed: ${seen.error.message}`);
      throw new HttpError(500, "Could not verify admin request");
    }
    if (seen.data) {
      throw new HttpError(401, "Admin nonce already used — sign again with a new nonce for each request");
    }

    const stored = await supabase.from("admin_nonces").insert({
      nonce,
      admin_wallet: wallet,
      message,
      message_timestamp: new Date(issuedAt).toISOString(),
    });
    if (stored.error) {
      if (stored.error.code === "23505") {
        throw new HttpError(401, "Admin nonce already used — sign again with a new nonce for each request");
      }
      console.error(`[admin] nonce insert failed: ${stored.error.message}`);
      throw new HttpError(500, "Could not verify admin request");
    }

    req.adminWallet = wallet;
    next();
  } catch (error) {
    const reason = error instanceof HttpError ? error.message : "Admin authentication failed";
    const walletHint = req.get("x-admin-wallet") ?? undefined;
    void logAdminAuthFailure(req, reason, walletHint);
    next(error);
  }
}