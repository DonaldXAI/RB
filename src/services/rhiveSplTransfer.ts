import { PublicKey } from "@solana/web3.js";
import type { ParsedTransactionMeta } from "@solana/web3.js";
import { solanaConnection } from "../config.js";

export type SplMintTransferCheck = {
  verified: boolean;
  senderWallet?: string;
  receivedUi?: number;
  error?: string;
};

function mintDeltas(meta: ParsedTransactionMeta, mint: string): Map<string, bigint> {
  const summed = (balances: ParsedTransactionMeta["preTokenBalances"]): Map<string, bigint> => {
    const totals = new Map<string, bigint>();
    for (const balance of balances ?? []) {
      if (balance.mint !== mint) continue;
      if (!balance.owner) continue;
      const owner = new PublicKey(balance.owner).toBase58();
      const raw = BigInt(balance.uiTokenAmount?.amount ?? "0");
      totals.set(owner, (totals.get(owner) ?? 0n) + raw);
    }
    return totals;
  };

  const pre = summed(meta.preTokenBalances);
  const post = summed(meta.postTokenBalances);
  const deltas = new Map<string, bigint>();
  for (const owner of new Set([...pre.keys(), ...post.keys()])) {
    deltas.set(owner, (post.get(owner) ?? 0n) - (pre.get(owner) ?? 0n));
  }
  return deltas;
}

function senderFrom(deltas: Map<string, bigint>): string | undefined {
  let sender: string | undefined;
  let lowest = 0n;
  for (const [owner, delta] of deltas) {
    if (delta < lowest) {
      lowest = delta;
      sender = owner;
    }
  }
  return sender;
}

export async function verifySplMintCredit(params: {
  txSignature: string;
  mint: string;
  destinationWallet: string;
  minAmountUi: number;
  decimals: number;
}): Promise<SplMintTransferCheck> {
  try {
    const tx = await solanaConnection.getParsedTransaction(params.txSignature, {
      maxSupportedTransactionVersion: 0,
      commitment: "finalized",
    });
    if (!tx) return { verified: false, error: "Transaction not found" };
    if (tx.meta?.err) return { verified: false, error: "Transaction failed on-chain" };
    if (!tx.meta) return { verified: false, error: "Transaction has no balance data" };

    const deltas = mintDeltas(tx.meta, params.mint);
    const senderWallet = senderFrom(deltas);
    const destination = new PublicKey(params.destinationWallet).toBase58();
    const receivedRaw = deltas.get(destination) ?? 0n;
    const scale = BigInt(10 ** params.decimals);
    const minRaw = BigInt(Math.round(params.minAmountUi * 10 ** params.decimals));
    if (receivedRaw < minRaw) {
      const receivedUi = Number(receivedRaw) / Number(scale);
      return {
        verified: false,
        senderWallet,
        receivedUi,
        error: `Expected at least ${params.minAmountUi} tokens, received ~${receivedUi}`,
      };
    }
    const receivedUi = Number(receivedRaw) / Number(scale);
    return { verified: true, senderWallet, receivedUi };
  } catch (error) {
    const message = error instanceof Error ? error.message : "RPC request failed";
    return { verified: false, error: message };
  }
}