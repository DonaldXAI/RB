# Callers — pre-launch QA (product)

## Backend / data

1. Supabase: run `sql/callers_industry_rules_v7.sql` (measured stats + rank ≥ 5); earlier v5/v6 if not applied.
2. Render: `HELIUS_API_KEY` set (already required), remove `BIRDEYE_API_KEY`, deploy backend (GeckoTerminal candles + DexScreener/Jupiter current MC).
3. One repair pass: set `CALLER_REPAIR_POOL_MC=true`, deploy, confirm logs show `repair reconcile complete`; remove flag after.
4. Spot-check `GET /api/callers/by-handle/:handle` for handles from your launch list: CA + symbol unchanged; MC may show `priceUnavailable` when no chart/market data exists; `peakMc >= currentMc` when priced.

## API guarantees (V1)

- Symbol + current MC from DexScreener (token mint); chart link may use DexScreener URL.
- Peak ≥ current; reconcile/cron can raise peak when price runs.
- Entry MC below $5k or no chart / market data → **`untracked`**: row stays in feed with **`priceUnavailable: true`**; not counted as measured for rank.
- Tracked vs claimed fields on caller objects; unclaimed bios not exposed.
- Rug when current ≤ 30% of entry; win when peak ≥ 2× entry and not rugged (sustain noted in audit only).

## Known limits (surface in UI via `trackingNote`)

- Entry MC is GeckoTerminal price x on-chain supply at/near `called_at` (not necessarily the X post second).
- Peaks: GeckoTerminal price candles x supply from `called_at`; illiquid / dead tokens may stay `untracked`.

## V1.1 backlog

- Periodic MC snapshots every 5m for forward-only peak (less reliance on OHLCV backfill).
- OG meta + share cards for `/callers/@handle`.