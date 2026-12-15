import {
  createAssociatedTokenAccountInstruction,
  createTransferInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { config, HttpError, solanaConnection } from "../config.js";
import { getRhiveMintDecimals } from "./rhiveMintMeta.js";

function escrowKeypair(): Keypair | null {
  const raw = config.RHIVE_CALLER_BOND_ESCROW_SIGNER?.trim();
  if (!raw) return null;
  try {
    const secret = bs58.decode(raw);
    return Keypair.fromSecretKey(secret);
  } catch {
    throw new HttpError(503, "Caller bond escrow signer is not configured correctly");
  }
}

export function bondEscrowCanSign(): boolean {
  return Boolean(config.RHIVE_CALLER_BOND_ESCROW_SIGNER && config.RHIVE_CALLER_BOND_ESCROW_WALLET);
}

/** Return full bond to submitter wallet. */
export async function returnCallerBondToWallet(
  recipientWallet: string,
  amountUi: number,
): Promise<string | null> {
  const mint = config.RHIVE_MINT_ADDRESS;
  const escrowWallet = config.RHIVE_CALLER_BOND_ESCROW_WALLET;
  const signer = escrowKeypair();
  if (!mint || !escrowWallet || !signer) return null;

  const decimals = await getRhiveMintDecimals(mint);
  const raw = BigInt(Math.round(amountUi * 10 ** decimals));
  if (raw <= 0n) return null;

  const mintPk = new PublicKey(mint);
  const recipient = new PublicKey(recipientWallet);
  const escrowPk = new PublicKey(escrowWallet);

  const fromAta = getAssociatedTokenAddressSync(mintPk, escrowPk);
  const toAta = getAssociatedTokenAddressSync(mintPk, recipient);

  const tx = new Transaction();
  const toInfo = await solanaConnection.getAccountInfo(toAta);
  if (!toInfo) {
    tx.add(
      createAssociatedTokenAccountInstruction(escrowPk, toAta, recipient, mintPk, TOKEN_PROGRAM_ID),
    );
  }
  tx.add(
    createTransferInstruction(fromAta, toAta, escrowPk, raw, [], TOKEN_PROGRAM_ID),
  );

  const signature = await sendAndConfirmTransaction(solanaConnection, tx, [signer], {
    commitment: "confirmed",
  });
  return signature;
}

/** Forfeit bond: burnPct to incinerator (token burn via transfer to dead) is complex; V1: burn share to treasury and remainder return disabled — split transfer burn + revenue. */
export async function forfeitCallerBond(
  recipientWallet: string,
  amountUi: number,
  burnPct: number,
): Promise<{ refundTx: string | null; treasuryTx: string | null }> {
  const burnAmount = amountUi * (burnPct / 100);
  const returnAmount = amountUi - burnAmount;
  const treasuryTx =
    burnAmount > 0 ? await returnCallerBondToWallet(config.REVENUE_WALLET_ADDRESS, burnAmount) : null;
  const refundTx = returnAmount > 0 ? await returnCallerBondToWallet(recipientWallet, returnAmount) : null;
  return { refundTx, treasuryTx };
}