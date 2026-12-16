/**
 * Build sql/callers_launch_seed.sql from data/callers-launch/*.csv
 *
 * Usage:
 *   npx tsx scripts/import-callers-launch.ts
 *   npx tsx scripts/import-callers-launch.ts --dry-run
 *
 * Then run the generated SQL once in Supabase SQL Editor.
 *
 * Do NOT run sql/callers_launch_data_fixup_v2.sql ($1 MC reset) — it hides calls from feeds.
 * Re-running this script skips existing post_url rows; it does not repair bad MC. Use reconcile + chart backfill.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data", "callers-launch");
const OUT_SQL = path.join(ROOT, "sql", "callers_launch_seed.sql");

const MIN_LIQ = Number(process.env.CALLER_MIN_LIQUIDITY_USD ?? 10_000);
const MIN_AGE_MIN = Number(process.env.CALLER_MIN_PAIR_AGE_MINUTES ?? 60);
const BASE58_CA = /^[1-9A-HJ-NP-Za-km-z]{32,48}$/;

/** CSV/scrape truth when Dex meta is wrong (e.g. WONDER/67 on unrelated mints). */
const TOKEN_LABEL_BY_CA = new Map<string, { symbol: string; name: string }>([
  ["S5v3YnyjmRD7mbA9JHJBRYKuquohkg3AMRnVF58pump", { symbol: "WONDER", name: "Wonder Dog" }],
  ["9AvytnUKsLxPxFHFqS6VLxaxt5p6BhYNr53SD2Chpump", { symbol: "67", name: "The Official 67 Coin" }],
  ["9HCCTHG92NSYAjiR23rGACJdzcappmGTS9Wd5X6Xpump", { symbol: "Clanker", name: "The Clanker" }],
]);

function resolveTokenLabels(
  ca: string,
  callSymbol: string | null,
  callName: string | null,
  dex: DexSnap | undefined,
): { symbol: string | null; name: string | null } {
  const override = TOKEN_LABEL_BY_CA.get(ca);
  const sym = callSymbol?.trim() || override?.symbol || dex?.symbol || null;
  const name = callName?.trim() || override?.name || dex?.name || null;
  return { symbol: sym, name: name };
}

type DexPair = {
  chainId?: string;
  pairAddress?: string;
  marketCap?: number;
  fdv?: number;
  liquidity?: { usd?: number };
  pairCreatedAt?: number;
  baseToken?: { address?: string; symbol?: string; name?: string };
};

type DexSnap = {
  symbol: string | null;
  name: string | null;
  marketCapUsd: number;
  liquidityUsd: number | null;
  pairAddress: string | null;
  pairCreatedAt: number | null;
};

function isValidSolanaMint(ca: string): boolean {
  return BASE58_CA.test(ca.trim());
}

function pickMarketCapUsd(pair: DexPair | undefined): number | null {
  if (!pair) return null;
  const mc = pair.marketCap ?? pair.fdv;
  if (typeof mc === "number" && Number.isFinite(mc) && mc > 0) return mc;
  return null;
}

function pickLiquidityUsd(pair: DexPair | undefined): number | null {
  const v = pair?.liquidity?.usd;
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v;
  return null;
}

function bestSolanaPair(pairs: DexPair[] | undefined, tokenCa: string): DexPair | undefined {
  if (!pairs?.length) return undefined;
  const sol = pairs.filter((p) => p.chainId === "solana" || !p.chainId);
  const list = sol.length ? sol : pairs;
  const basePairs = list.filter((p) => p.baseToken?.address === tokenCa);
  if (!basePairs.length) return undefined;
  return basePairs.sort((a, b) => (pickLiquidityUsd(b) ?? 0) - (pickLiquidityUsd(a) ?? 0))[0];
}

function mapPair(ca: string, pair: DexPair | undefined): DexSnap | null {
  if (!pair || pair.baseToken?.address !== ca) return null;
  const marketCapUsd = pickMarketCapUsd(pair);
  if (marketCapUsd === null) return null;
  return {
    symbol: pair.baseToken?.symbol ?? null,
    name: pair.baseToken?.name ?? null,
    marketCapUsd,
    liquidityUsd: pickLiquidityUsd(pair),
    pairAddress: pair?.pairAddress ?? null,
    pairCreatedAt: pair?.pairCreatedAt ?? null,
  };
}

/** Legacy one-off seed only — production pricing is Birdeye via `callerPriceTracker`. */
async function fetchDexScreenerTokensBatch(tokenCas: string[]): Promise<Map<string, DexSnap>> {
  const unique = [...new Set(tokenCas.map((c) => c.trim()).filter(isValidSolanaMint))];
  const out = new Map<string, DexSnap>();
  const chunkSize = 25;
  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const url = `https://api.dexscreener.com/latest/dex/tokens/${chunk.map(encodeURIComponent).join(",")}`;
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) continue;
    const body = (await response.json().catch(() => null)) as { pairs?: DexPair[] } | null;
    const pairs = body?.pairs ?? [];
    for (const ca of chunk) {
      const pair = bestSolanaPair(pairs, ca);
      const mapped = mapPair(ca, pair);
      if (mapped) out.set(ca, mapped);
    }
  }
  return out;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ",") {
      row.push(cell);
      cell = "";
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && next === "\n") i += 1;
      row.push(cell);
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      cell = "";
      continue;
    }
    cell += ch;
  }
  if (cell.length || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function rowsToObjects(csvPath: string): Record<string, string>[] {
  const raw = fs.readFileSync(csvPath, "utf8");
  const table = parseCsv(raw);
  if (!table.length) return [];
  const headers = table[0]!.map((h) => h.trim());
  return table.slice(1).map((cells) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = (cells[i] ?? "").trim();
    });
    return obj;
  });
}

function sqlLiteral(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "null";
  return `'${value.replace(/'/g, "''")}'`;
}

function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@/, "").toLowerCase();
}

function evaluateQuality(snapshot: DexSnap): { qualityPassed: boolean; isHighRisk: boolean } {
  const liq = snapshot.liquidityUsd ?? 0;
  const created = snapshot.pairCreatedAt;
  const ageMin =
    created && created > 0 ? (Date.now() - created) / 60_000 : Number.POSITIVE_INFINITY;
  const qualityPassed = liq >= MIN_LIQ && ageMin >= MIN_AGE_MIN;
  const isHighRisk = liq < MIN_LIQ || ageMin < MIN_AGE_MIN;
  return { qualityPassed, isHighRisk };
}

function seedBondSignature(postId: string): string {
  const base = `launchseed${postId.replace(/\D/g, "")}`;
  return base.padEnd(64, "0").slice(0, 88);
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const callersPath = path.join(DATA_DIR, "callers.csv");
  const callsPath = path.join(DATA_DIR, "calls_entries_only.csv");
  if (!fs.existsSync(callersPath) || !fs.existsSync(callsPath)) {
    console.error("Missing CSVs in data/callers-launch/ (callers.csv, calls_entries_only.csv)");
    process.exit(1);
  }

  const callerRows = rowsToObjects(callersPath);
  const callRows = rowsToObjects(callsPath);

  const callerByHandle = new Map<string, Record<string, string>>();
  for (const c of callerRows) {
    const h = normalizeHandle(c.handle ?? "");
    if (!h) continue;
    callerByHandle.set(h, c);
  }

  type RawCall = {
    handle: string;
    postId: string;
    postUrl: string;
    calledAt: string;
    ca: string;
    symbol: string | null;
    name: string | null;
  };
  const byPost = new Map<string, RawCall>();
  const rawCalls: RawCall[] = callRows
    .map((r) => ({
      handle: normalizeHandle(r.handle ?? ""),
      postId: r.post_id ?? "",
      postUrl: r.post_url ?? "",
      calledAt: r.post_time_utc ?? "",
      ca: (r.ca ?? "").trim(),
      symbol: r.token_symbol?.trim() || null,
      name: r.token_name?.trim() || null,
    }))
    .filter((r) => r.handle && r.postUrl && r.calledAt && r.ca);

  for (const row of rawCalls) {
    const existing = byPost.get(row.postUrl);
    if (!existing) {
      byPost.set(row.postUrl, row);
      continue;
    }
    const preferRow =
      row.ca.toLowerCase().endsWith("pump") && !existing.ca.toLowerCase().endsWith("pump") ? row : existing;
    byPost.set(row.postUrl, preferRow);
  }
  const calls = [...byPost.values()];

  const uniqueCas = [...new Set(calls.map((c) => c.ca))];
  const dexMap = await fetchDexScreenerTokensBatch(uniqueCas);

  const lines: string[] = [
    "-- Generated by scripts/import-callers-launch.ts — run ONCE in Supabase SQL Editor.",
    "-- Prod launch data: is_demo=false, moderation_status=published, bond_status=returned.",
    "-- Requires sql/callers_v1_hardening.sql applied.",
    "",
    "begin;",
    "",
  ];

  let callersUpserted = 0;
  const handlesNeeded = new Set(calls.map((c) => c.handle));
  for (const handle of handlesNeeded) {
    const meta = callerByHandle.get(handle);
    const displayName = meta?.display_name ?? handle;
    const profileUrl = meta?.profile_url ?? `https://x.com/${handle}`;
    lines.push(
      `insert into public.callers (handle, display_name, platform, profile_url, bio, is_demo, is_rhive_verified, is_identity_verified)`,
      `values (${sqlLiteral(handle)}, ${sqlLiteral(displayName)}, 'x', ${sqlLiteral(profileUrl)}, null, false, false, false)`,
      `on conflict (handle) do update set`,
      `  display_name = excluded.display_name,`,
      `  profile_url = excluded.profile_url,`,
      `  bio = coalesce(excluded.bio, public.callers.bio);`,
      "",
    );
    callersUpserted += 1;
  }

  let insertedCalls = 0;
  let skippedNoDex = 0;
  let skippedInvalidCa = 0;

  for (const call of calls) {
    if (!isValidSolanaMint(call.ca)) {
      skippedInvalidCa += 1;
      continue;
    }
    const dex = dexMap.get(call.ca);
    if (!dex) {
      skippedNoDex += 1;
      continue;
    }
    const quality = evaluateQuality(dex);
    const { symbol, name } = resolveTokenLabels(call.ca, call.symbol, call.name, dex);
    const bondSig = seedBondSignature(call.postId || call.postUrl);
    const placeholderEntryMc = 1;

    lines.push(
      `insert into public.caller_calls (`,
      `  caller_id, token_ca, token_symbol, token_name, post_url, called_at,`,
      `  pair_address, entry_mc, entry_liquidity_usd, peak_mc, current_mc,`,
      `  quality_passed, is_high_risk, moderation_status, tracking_status,`,
      `  bond_tx_signature, bond_amount_ui, bond_status, is_demo`,
      `)`,
      `select c.id,`,
      `  ${sqlLiteral(call.ca)}, ${sqlLiteral(symbol)}, ${sqlLiteral(name)},`,
      `  ${sqlLiteral(call.postUrl)}, ${sqlLiteral(call.calledAt)}::timestamptz,`,
      `  ${sqlLiteral(dex.pairAddress)}, ${placeholderEntryMc}, ${dex.liquidityUsd ?? "null"},`,
      `  0, ${placeholderEntryMc},`,
      `  ${quality.qualityPassed}, ${quality.isHighRisk}, 'published', 'tracking',`,
      `  ${sqlLiteral(bondSig)}, null, 'returned', false`,
      `from public.callers c`,
      `where c.handle = ${sqlLiteral(call.handle)} and c.is_demo = false`,
      `and not exists (select 1 from public.caller_calls x where x.post_url = ${sqlLiteral(call.postUrl)});`,
      "",
    );
    insertedCalls += 1;
  }

  lines.push(
    "do $$",
    "declare r record;",
    "begin",
    "  for r in select distinct caller_id from public.caller_calls where bond_tx_signature like 'launchseed%' loop",
    "    perform public.refresh_caller_stats(r.caller_id);",
    "  end loop;",
    "  perform public.refresh_all_caller_ranks();",
    "end $$;",
    "",
    "commit;",
    "",
  );

  if (!dryRun) {
    fs.writeFileSync(OUT_SQL, lines.join("\n"), "utf8");
  }

  console.log(
    JSON.stringify(
      {
        callersUpserted,
        callsInCsv: calls.length,
        sqlInsertsAttempted: insertedCalls,
        skippedInvalidCa,
        skippedNoDex,
        dexResolved: dexMap.size,
        uniqueCas: uniqueCas.length,
        output: dryRun ? "(dry run — file not written)" : OUT_SQL,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});