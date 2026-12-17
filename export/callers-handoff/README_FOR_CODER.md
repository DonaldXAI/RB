# RaidHive Verified Callers — data handoff

## Files in this folder

| File | Purpose |
|------|--------|
| `callers.csv` | 47 KOL handles (metadata, bios) |
| `calls_entries_only.csv` | 232 call rows (post URL, CA, symbol, `post_time_utc`) |
| `callers_launch_seed.sql` | SQL to insert callers + calls into Supabase (run once) |
| `callers_pumpc_mint_fixup.sql` | One-shot fix if bad `…Wpumpc` mints already in DB |
| `callers_industry_rules_v7.sql` | Stats/rank rules (measured calls, rank after 5) |

**API base (prod):** `https://rb-d5yp.onrender.com`  
**Public checks:** `GET /api/callers/config`, `/feed`, `/leaderboard`

## Backend state (Dec 2025)

- Launch list lives in Supabase `callers` + `caller_calls` — not replaced by the price pipeline.
- MC/win/rug: GeckoTerminal + DexScreener + Jupiter + Helius (no Birdeye). Background refresh every 15 min.
- UI must render **all** feed rows; when `priceUnavailable: true`, show symbol/post/CA but MC as "—" (do not hide row).
- Leaderboard may return `measurementPending: true` until calls are priced (`qualifyingCalls` ≥ 5 per caller).
- Deploy `main` ≥ commit `e9590c2` for feed visibility + unranked roster fallback.

## If “nothing shows” on Lovable

1. Confirm frontend hits **`GET /api/callers/feed`** and **`/leaderboard`** (not empty mock data).
2. Do not filter out `priceUnavailable` calls.
3. Show unranked roster when `entries.length` > 0 and ranks are null (`measurementPending`).
4. Supabase: run fixup + seed + v7 SQL if DB never seeded.
5. Render: `HELIUS_API_KEY`, optional one-time `CALLER_REPAIR_POOL_MC=true` then remove.

## Pricing code (backend) — no Birdeye (Dec 2026)

Folder **backend-pricing/**: send the **whole folder**. Birdeye was removed (it cost too much). Pricing now uses GeckoTerminal candles (free), DexScreener current MC (free), Jupiter price backup (free), and Helius supply (HELIUS_API_KEY).

Read **backend-pricing/PRICE_PIPELINE.md** first. The old backend-birdeye/ copy is in the original upload zip only.

## Docs in repo

`docs/LOVABLE_CALLERS.md`, `docs/CALLERS_API.md`, `docs/CALLERS_MARKET_RULES.md`