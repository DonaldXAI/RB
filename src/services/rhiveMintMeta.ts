import { PublicKey } from "@solana/web3.js";
import { solanaConnection } from "../config.js";

const decimalsCache = new Map<string, number>();

export async function getRhiveMintDecimals(mint: string): Promise<number> {
  const cached = decimalsCache.get(mint);
  if (cached !== undefined) return cached;
  const info = await solanaConnection.getParsedAccountInfo(new PublicKey(mint));
  const parsed = info.value?.data;
  if (parsed && typeof parsed === "object" && "parsed" in parsed) {
    const dec = (parsed as { parsed?: { info?: { decimals?: number } } }).parsed?.info?.decimals;
    if (typeof dec === "number") {
      decimalsCache.set(mint, dec);
      return dec;
    }
  }
  return 6;
}