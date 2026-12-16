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

- Launch list lives in Supabase `callers` + `caller_calls` — not replaced by Birdeye.
- MC/win/rug: **Birdeye** (`BIRDEYE_API_KEY` on Render). Cron every 5m.
- UI must render **all** feed rows; when `priceUnavailable: true`, show symbol/post/CA but MC as "—" (do not hide row).
- Leaderboard may return `measurementPending: true` until Birdeye prices calls (`qualifyingCalls` ≥ 5 per caller).
- Deploy `main` ≥ commit `e9590c2` for feed visibility + unranked roster fallback.

## If “nothing shows” on Lovable

1. Confirm frontend hits **`GET /api/callers/feed`** and **`/leaderboard`** (not empty mock data).
2. Do not filter out `priceUnavailable` calls.
3. Show unranked roster when `entries.length` > 0 and ranks are null (`measurementPending`).
4. Supabase: run fixup + seed + v7 SQL if DB never seeded.
5. Render: `BIRDEYE_API_KEY`, optional one-time `CALLER_REPAIR_POOL_MC=true` then remove.

## Birdeye pricing code (backend)

Folder **`backend-birdeye/`** — send the **whole folder**, not just three files.

**Must include `callerCallTracking.ts`** — that is the 5‑minute cron/reconcile that writes `tracking_status` (`untracked` vs tracked) and updates MC in Supabase. Without it, `birdeye.ts` + `callerPriceTracker.ts` only fetch prices and never explain why the site shows `priceUnavailable`.

Read **`backend-birdeye/PRICE_PIPELINE.md`** first.

## Docs in repo

`docs/LOVABLE_CALLERS.md`, `docs/CALLERS_API.md`, `docs/CALLERS_MARKET_RULES.md`