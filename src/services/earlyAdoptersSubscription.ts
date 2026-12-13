import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { asUsdc, config, HttpError, supabase, throwDb } from "../config.js";
import { EA_INVITES_PER_CYCLE } from "../lib/earlyAdopters/constants.js";
import { tierFromUsdValue } from "../lib/rhiveTier.js";
import { resolveRhiveTierForWallet } from "./rhiveBalance.js";
import { verifyUsdcTransfer } from "./helius.js";
import { earlyAdoptersConfig } from "../lib/earlyAdopters/config.js";

export function subscriptionQuoteAmountUsdc(founderId: string, walletAddress: string | null): Promise<{
  amountUsdc: number;
  tier: "standard" | "discounted";
}> {
  return (async () => {
    const ea = earlyAdoptersConfig();
    let discounted = false;
    if (config.rhiveTiersEnabled && walletAddress?.trim()) {
      const { usdValue } = await resolveRhiveTierForWallet(walletAddress);
      const tier = tierFromUsdValue(usdValue, {
        silverUsd: config.RHIVE_SILVER_USD,
        goldUsd: config.RHIVE_GOLD_USD,
      });
      discounted = tier === "silver" || tier === "gold";
    }
    void founderId;
    return {
      amountUsdc: discounted ? ea.subDiscountedUsdc : ea.subStandardUsdc,
      tier: discounted ? "discounted" : "standard",
    };
  })();
}

export async function createSubscriptionIntent(founderId: string, walletAddress: string | null) {
  const quote = await subscriptionQuoteAmountUsdc(founderId, walletAddress);
  const publicRef = `sub_${randomUUID()}`;
  const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const inserted = await supabase
    .from("ea_payment_intents")
    .insert({
      public_ref: publicRef,
      intent_type: "subscription",
      founder_id: founderId,
      amount_usdc: quote.amountUsdc,
      status: "pending",
      expires_at: expiresAt,
      metadata: { tier: quote.tier },
    })
    .select("id, public_ref, amount_usdc, expires_at, metadata")
    .single();
  if (inserted.error) throwDb(inserted.error, "create ea payment intent");
  return {
    intentId: inserted.data.id as string,
    publicRef: inserted.data.public_ref as string,
    amountUsdc: asUsdc(inserted.data.amount_usdc),
    tier: (inserted.data.metadata as { tier?: string })?.tier ?? quote.tier,
    treasuryWallet: config.REVENUE_WALLET_ADDRESS,
    usdcMint: config.USDC_MINT_ADDRESS,
    expiresAt: inserted.data.expires_at as string,
  };
}

export async function confirmSubscriptionPayment(input: {
  founderId: string;
  publicRef: string;
  txSignature: string;
}) {
  const intent = await supabase
    .from("ea_payment_intents")
    .select("*")
    .eq("public_ref", input.publicRef)
    .eq("founder_id", input.founderId)
    .maybeSingle();
  if (intent.error) throwDb(intent.error, "load ea intent");
  if (!intent.data) throw new HttpError(404, "Payment intent not found");
  if (intent.data.status === "paid") {
    return { ok: true as const, alreadyPaid: true };
  }
  if (intent.data.status !== "pending") throw new HttpError(409, "Payment intent is not payable");
  if (Date.parse(intent.data.expires_at as string) < Date.now()) {
    throw new HttpError(409, "Payment intent expired");
  }

  const used = await supabase.from("used_transactions").select("signature").eq("signature", input.txSignature).maybeSingle();
  if (used.error) throwDb(used.error, "check tx reuse");
  if (used.data) throw new HttpError(409, "Transaction signature was already used");

  const amountUsdc = asUsdc(intent.data.amount_usdc);
  const transfer = await verifyUsdcTransfer(input.txSignature, [
    { destinationWallet: config.REVENUE_WALLET_ADDRESS, minAmountUsdc: amountUsdc },
  ]);
  if (!transfer.verified) throw new HttpError(400, "Subscription payment could not be verified");

  await supabase.from("used_transactions").insert({ signature: input.txSignature, purpose: "ea_subscription" });

  const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const tier = (intent.data.metadata as { tier?: string })?.tier ?? "standard";

  const sub = await supabase
    .from("ea_founder_subscriptions")
    .insert({
      founder_id: input.founderId,
      tier,
      amount_usdc: amountUsdc,
      tx_signature: input.txSignature,
      payment_intent_id: intent.data.id,
      status: "active",
      current_period_end: periodEnd,
      invites_used: 0,
      invites_limit: EA_INVITES_PER_CYCLE,
    })
    .select("id, current_period_end, invites_limit")
    .single();
  if (sub.error) throwDb(sub.error, "activate ea subscription");

  await supabase
    .from("ea_payment_intents")
    .update({ status: "paid", tx_signature: input.txSignature, paid_at: new Date().toISOString() })
    .eq("id", intent.data.id);

  return {
    ok: true as const,
    alreadyPaid: false,
    subscriptionId: sub.data.id as string,
    currentPeriodEnd: sub.data.current_period_end as string,
    invitesLimit: sub.data.invites_limit as number,
  };
}

export function verifyEaWebhookSecret(header: string | undefined): boolean {
  const secret = earlyAdoptersConfig().webhookSecret;
  if (!secret) return false;
  const provided = (header ?? "").trim();
  if (!provided) return false;
  try {
    const a = Buffer.from(provided);
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function hashWebhookEventKey(key: string): string {
  return createHmac("sha256", config.SUPABASE_SERVICE_ROLE_KEY).update(key).digest("hex");
}