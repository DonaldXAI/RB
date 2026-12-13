import { randomUUID } from "node:crypto";
import { asUsdc, config, HttpError, supabase, throwDb } from "../config.js";
import { requireBetaRewardsWallet } from "../lib/earlyAdopters/config.js";
import { verifyUsdcTransfer } from "./helius.js";

export const EA_MIN_REWARD_USDC = 1.5;

export async function getBetaBalance(founderId: string) {
  const row = await supabase
    .from("ea_founder_beta_balances")
    .select("balance_usdc, reserved_usdc")
    .eq("founder_id", founderId)
    .maybeSingle();
  if (row.error) throwDb(row.error, "load ea beta balance");
  const balance = asUsdc(row.data?.balance_usdc ?? 0);
  const reserved = asUsdc(row.data?.reserved_usdc ?? 0);
  return {
    balanceUsdc: balance,
    reservedUsdc: reserved,
    availableUsdc: asUsdc(Math.max(0, balance - reserved)),
  };
}

async function ensureBalanceRow(founderId: string) {
  await supabase.from("ea_founder_beta_balances").upsert({ founder_id: founderId }, { onConflict: "founder_id" });
}

export async function createBetaBalanceDepositIntent(founderId: string, amountUsdc: number) {
  if (amountUsdc < EA_MIN_REWARD_USDC) throw new HttpError(400, `Minimum deposit is ${EA_MIN_REWARD_USDC} USDC`);
  const publicRef = `ebb_${randomUUID()}`;
  const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const inserted = await supabase
    .from("ea_payment_intents")
    .insert({
      public_ref: publicRef,
      intent_type: "beta_balance",
      founder_id: founderId,
      amount_usdc: amountUsdc,
      status: "pending",
      expires_at: expiresAt,
    })
    .select("id, public_ref, amount_usdc, expires_at")
    .single();
  if (inserted.error) throwDb(inserted.error, "create beta balance intent");
  return {
    publicRef: inserted.data.public_ref as string,
    amountUsdc: asUsdc(inserted.data.amount_usdc),
    betaRewardsWallet: requireBetaRewardsWallet(),
    usdcMint: config.USDC_MINT_ADDRESS,
    expiresAt: inserted.data.expires_at as string,
  };
}

export async function confirmBetaBalanceDeposit(input: {
  founderId: string;
  publicRef: string;
  txSignature: string;
}) {
  const intent = await supabase
    .from("ea_payment_intents")
    .select("*")
    .eq("public_ref", input.publicRef)
    .eq("founder_id", input.founderId)
    .eq("intent_type", "beta_balance")
    .maybeSingle();
  if (intent.error) throwDb(intent.error, "load beta intent");
  if (!intent.data) throw new HttpError(404, "Deposit intent not found");
  if (intent.data.status === "paid") return { ok: true as const, alreadyPaid: true };
  if (intent.data.status !== "pending") throw new HttpError(409, "Intent not payable");

  const used = await supabase.from("used_transactions").select("signature").eq("signature", input.txSignature).maybeSingle();
  if (used.error) throwDb(used.error, "check tx");
  if (used.data) throw new HttpError(409, "Transaction signature was already used");

  const amountUsdc = asUsdc(intent.data.amount_usdc);
  const transfer = await verifyUsdcTransfer(input.txSignature, [
    { destinationWallet: requireBetaRewardsWallet(), minAmountUsdc: amountUsdc },
  ]);
  if (!transfer.verified) throw new HttpError(400, "Deposit could not be verified");

  await supabase.from("used_transactions").insert({ signature: input.txSignature, purpose: "ea_beta_balance" });
  await ensureBalanceRow(input.founderId);

  const bal = await getBetaBalance(input.founderId);
  const newBalance = asUsdc(bal.balanceUsdc + amountUsdc);
  await supabase
    .from("ea_founder_beta_balances")
    .update({ balance_usdc: newBalance, updated_at: new Date().toISOString() })
    .eq("founder_id", input.founderId);

  await supabase.from("ea_founder_beta_ledger").insert({
    founder_id: input.founderId,
    amount_usdc: amountUsdc,
    entry_type: "deposit",
    tx_signature: input.txSignature,
  });

  await supabase
    .from("ea_payment_intents")
    .update({ status: "paid", tx_signature: input.txSignature, paid_at: new Date().toISOString() })
    .eq("id", intent.data.id);

  return { ok: true as const, alreadyPaid: false, balanceUsdc: newBalance };
}

export async function reserveInviteReward(founderId: string, inviteId: string, amountUsdc: number) {
  if (amountUsdc <= 0) return;
  await ensureBalanceRow(founderId);
  const bal = await getBetaBalance(founderId);
  if (bal.availableUsdc < amountUsdc) {
    throw new HttpError(409, "Insufficient beta rewards balance — top up first", {
      code: "EA_INSUFFICIENT_BETA_BALANCE",
    });
  }
  const reserved = asUsdc(bal.reservedUsdc + amountUsdc);
  await supabase
    .from("ea_founder_beta_balances")
    .update({ reserved_usdc: reserved, updated_at: new Date().toISOString() })
    .eq("founder_id", founderId);
  await supabase.from("ea_founder_beta_ledger").insert({
    founder_id: founderId,
    invite_id: inviteId,
    amount_usdc: amountUsdc,
    entry_type: "reserve",
  });
  await supabase.from("ea_invites").update({ reserved_usdc: amountUsdc }).eq("id", inviteId);
}

export async function releaseInviteReserve(founderId: string, inviteId: string, amountUsdc: number) {
  if (amountUsdc <= 0) return;
  const bal = await getBetaBalance(founderId);
  const reserved = asUsdc(Math.max(0, bal.reservedUsdc - amountUsdc));
  await supabase
    .from("ea_founder_beta_balances")
    .update({ reserved_usdc: reserved, updated_at: new Date().toISOString() })
    .eq("founder_id", founderId);
  await supabase.from("ea_founder_beta_ledger").insert({
    founder_id: founderId,
    invite_id: inviteId,
    amount_usdc: amountUsdc,
    entry_type: "release",
  });
  await supabase.from("ea_invites").update({ reserved_usdc: 0 }).eq("id", inviteId);
}