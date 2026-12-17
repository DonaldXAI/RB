import { PublicKey } from "@solana/web3.js";

/** Pump.fun and some launchpads use 43–45 char mint strings. */
const BASE58_CA = /^[1-9A-HJ-NP-Za-km-z]{32,48}$/;

/** Regex + @solana/web3.js decode (one bad mint in a Helius batch fails the whole RPC call). */
export function isValidSolanaMint(ca: string): boolean {
  const t = ca.trim();
  if (!BASE58_CA.test(t)) return false;
  try {
    new PublicKey(t);
    return true;
  } catch {
    return false;
  }
}