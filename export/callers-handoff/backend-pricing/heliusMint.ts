/**
 * Token supply + mint/freeze authority from Helius RPC (solanaConnection = mainnet.helius-rpc.com, HELIUS_API_KEY).
 * One getMultipleAccounts (jsonParsed) call covers up to 100 mints. Cached per mint (supply rarely changes).
 * Market cap used by caller pricing = USD price x on-chain supply (ui amount, burns already excluded).
 */
import { PublicKey, type ParsedAccountData } from "@solana/web3.js";
import { solanaConnection } from "../config.js";
import { isValidSolanaMint } from "../lib/solanaMint.js";

export type MintInfo = {
  mint: string;
  decimals: number;
  /** UI supply (raw / 10^decimals). */
  supply: number;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  tokenProgram: string;
};

const OK_TTL_MS = 6 * 60 * 60_000;
const MISS_TTL_MS = 10 * 60_000;
const cache = new Map<string, { info: MintInfo | null; expiresAt: number }>();

function parseMint(mint: string, data: ParsedAccountData | Buffer | undefined, owner: string): MintInfo | null {
  if (!data || Buffer.isBuffer(data)) return null;
  const parsed = data.parsed as { type?: string; info?: Record<string, unknown> } | undefined;
  if (parsed?.type !== "mint" || !parsed.info) return null;
  const decimals = Number(parsed.info.decimals);
  const rawSupply = String(parsed.info.supply ?? "");
  if (!Number.isInteger(decimals) || !/^\d+$/.test(rawSupply)) return null;
  const supply = Number(rawSupply) / 10 ** decimals;
  if (!(supply > 0) || !Number.isFinite(supply)) return null;
  const mintAuthority = (parsed.info.mintAuthority as string | null | undefined) ?? null;
  const freezeAuthority = (parsed.info.freezeAuthority as string | null | undefined) ?? null;
  return {
    mint,
    decimals,
    supply,
    mintAuthority,
    freezeAuthority,
    mintAuthorityRevoked: mintAuthority === null,
    freezeAuthorityRevoked: freezeAuthority === null,
    tokenProgram: owner,
  };
}

export type MintInfoOutcome = { status: "ok"; info: MintInfo } | { status: "unavailable" } | { status: "transport_error" };

/** Batch lookup. Mints that fail transport are reported as transport_error (not cached). */
export async function fetchMintInfos(mints: string[]): Promise<Map<string, MintInfoOutcome>> {
  const out = new Map<string, MintInfoOutcome>();
  const unique = [...new Set(mints.map((m) => m.trim()).filter(isValidSolanaMint))];
  const now = Date.now();
  const todo: string[] = [];
  for (const m of unique) {
    const hit = cache.get(m);
    if (hit && hit.expiresAt > now) {
      out.set(m, hit.info ? { status: "ok", info: hit.info } : { status: "unavailable" });
    } else {
      todo.push(m);
    }
  }
  for (let i = 0; i < todo.length; i += 100) {
    const chunk = todo.slice(i, i + 100);
    const rpcMints: string[] = [];
    for (const m of chunk) {
      try {
        new PublicKey(m);
        rpcMints.push(m);
      } catch {
        cache.set(m, { info: null, expiresAt: Date.now() + MISS_TTL_MS });
        out.set(m, { status: "unavailable" });
      }
    }
    if (!rpcMints.length) continue;

    const applyAccounts = (mints: string[], accounts: Awaited<ReturnType<typeof solanaConnection.getMultipleParsedAccounts>>) => {
      mints.forEach((m, idx) => {
        const acc = accounts.value[idx];
        const info = acc ? parseMint(m, acc.data as ParsedAccountData | Buffer, acc.owner.toBase58()) : null;
        cache.set(m, { info, expiresAt: Date.now() + (info ? OK_TTL_MS : MISS_TTL_MS) });
        out.set(m, info ? { status: "ok", info } : { status: "unavailable" });
      });
    };

    try {
      const accounts = await solanaConnection.getMultipleParsedAccounts(
        rpcMints.map((m) => new PublicKey(m)),
        { commitment: "confirmed" },
      );
      applyAccounts(rpcMints, accounts);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      console.warn("[helius] getMultipleParsedAccounts batch failed", msg, "— retrying per mint");
      for (const m of rpcMints) {
        try {
          const accounts = await solanaConnection.getMultipleParsedAccounts([new PublicKey(m)], {
            commitment: "confirmed",
          });
          applyAccounts([m], accounts);
        } catch (oneErr) {
          const oneMsg = oneErr instanceof Error ? oneErr.message : String(oneErr);
          if (oneMsg.includes("Invalid public key")) {
            console.warn("[helius] invalid mint skipped", m.slice(0, 12) + "…");
            cache.set(m, { info: null, expiresAt: Date.now() + MISS_TTL_MS });
            out.set(m, { status: "unavailable" });
          } else {
            out.set(m, { status: "transport_error" });
          }
        }
      }
    }
  }
  return out;
}

export async function fetchMintInfo(mint: string): Promise<MintInfoOutcome> {
  const res = await fetchMintInfos([mint]);
  return res.get(mint.trim()) ?? { status: "unavailable" };
}
