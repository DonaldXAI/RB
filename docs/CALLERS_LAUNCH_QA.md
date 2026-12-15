# Callers — pre-launch QA (product)

## Backend / data

1. Supabase: run `sql/callers_untracked_v5.sql` (adds `tracking_status = untracked`, quality_calls gate, rank ≥ 3).
2. Render: deploy latest backend (pump-pool excluded, Gecko repricing, untracked calls hidden from public API).
3. One repair pass: set `CALLER_REPAIR_POOL_MC=true`, deploy, confirm logs show `markedUntracked` + `geckoPeaks`; remove flag after.
4. Spot-check `GET /api/callers/by-handle/:handle` for sample handles: symbol matches Dex for CA, no $1 rows in response, `peakMc >= currentMc`.

## API guarantees (V1)

- Symbol + MC from the call’s mint on DexScreener.
- Peak ≥ current; reconcile/cron can raise peak when price runs.
- `$1` / placeholder entries and calls with no qualified AMM pool (≥ $5k liq, non–pump.fun) are **`untracked`** — hidden from public feeds, not counted toward rank.
- Tracked vs claimed fields on caller objects; unclaimed bios not exposed.
- Rug when current ≤ 30% of entry; win when peak ≥ 2× entry (sustain window) and not rugged.

## Known limits (surface in UI via `trackingNote`)

- Entry MC is first reliable Dex snapshot after indexing (not necessarily the X post second).
- Peaks: Dex window estimate + **GeckoTerminal OHLCV backfill** on reconcile for flat rows; very old or illiquid pairs may stay at **1.0×**.

## V1.1 backlog

- Periodic MC snapshots every 5m for forward-only peak (less reliance on OHLCV backfill).
- OG meta + share cards for `/callers/@handle`.