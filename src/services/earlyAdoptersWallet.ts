import { PublicKey } from "@solana/web3.js";
import { assertWalletAddress, HttpError, solanaConnection } from "../config.js";

const MIN_TX_COUNT = 5;
const MIN_WALLET_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export async function assessWalletForEarlyAdopters(walletRaw: string | null | undefined): Promise<{
  ok: boolean;
  txCount: number;
  firstTxAt: string | null;
  message: string;
}> {
  if (!walletRaw?.trim()) {
    return { ok: false, txCount: 0, firstTxAt: null, message: "Link a Solana wallet on your profile first" };
  }
  let wallet: string;
  try {
    wallet = assertWalletAddress(walletRaw);
  } catch {
    return { ok: false, txCount: 0, firstTxAt: null, message: "Invalid wallet on profile" };
  }

  try {
    const pubkey = new PublicKey(wallet);
    const sigs = await solanaConnection.getSignaturesForAddress(pubkey, { limit: 25 });
    const txCount = sigs.length;
    const oldest = sigs.length > 0 ? sigs[sigs.length - 1]?.blockTime : null;
    const firstTxAt = oldest ? new Date(oldest * 1000).toISOString() : null;
    const ageOk = oldest ? Date.now() - oldest * 1000 >= MIN_WALLET_AGE_MS : false;
    const countOk = txCount >= MIN_TX_COUNT;
    const ok = countOk || ageOk;
    const message = ok
      ? "Wallet activity OK"
      : `Need at least ${MIN_TX_COUNT} recent txs or a wallet older than 30 days`;
    return { ok, txCount, firstTxAt, message };
  } catch (error) {
    console.error("[ea] wallet assess", error);
    throw new HttpError(503, "Could not verify wallet activity — try again");
  }
}