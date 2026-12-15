# Callers — pre-launch QA (product)

## Backend / data

1. Supabase: launch fixups applied; `callers_stats_refresh_v2.sql` applied.
2. Render: latest backend deployed (strict per-CA Dex, MC merge, peak windows, public call filter).
3. Production reconcile: `POST /api/admin/callers/reconcile-prices` or `npm run reconcile:caller-prices` until `skippedNoDex` stabilizes.
4. Spot-check `GET /api/callers/by-handle/:handle` for sample handles: symbol matches Dex for CA, no $1 rows in response, `peakMc >= currentMc`.

## API guarantees (V1)

- Symbol + MC from the call’s mint on DexScreener.
- Peak ≥ current; reconcile/cron can raise peak when price runs.
- Calls below min MC / no Dex are excluded from feed and by-handle responses.
- Tracked vs claimed fields on caller objects; unclaimed bios not exposed.
- Rug when current ≤ 30% of entry; win when peak ≥ 2× entry (sustain window) and not rugged.

## Known limits (surface in UI via `trackingNote`)

- Entry MC is first reliable Dex snapshot after indexing (not necessarily the X post second).
- Peaks: Dex window estimate + **GeckoTerminal OHLCV backfill** on reconcile for flat rows; very old or illiquid pairs may stay at **1.0×**.

## V1.1 backlog

- Periodic MC snapshots every 5m for forward-only peak (less reliance on OHLCV backfill).
- OG meta + share cards for `/callers/@handle`.