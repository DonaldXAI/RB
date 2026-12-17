# Callers — market-style rules (V1)

**Your uploaded caller list** stays in Supabase (`callers`, `caller_calls` from launch seed / ingest). The price pipeline (GeckoTerminal candles + DexScreener / Jupiter current MC + Helius supply) only **re-prices** existing rows (MC, win, rug) — it does not replace handles, posts, or CAs.

Aligned with common Solana caller boards ([calls.team methodology](https://calls.team/methodology/), [XSCAN scoring](https://www.xscan.wtf/docs/scoring), similar hit-rate UIs).

## Measured call

Counts toward **hit rate**, **avg peak**, and **rank** when all are true:

- Published, not demo
- Chart-priced (`tracking_status` ≠ `untracked`, `entry_mc` ≥ **$5,000**)
- `quality_passed` (liquidity ≥ `CALLER_MIN_POOL_LIQUIDITY_USD`, default **$1k**; stricter **$10k** → `is_high_risk` chip only)

Excluded from stats: sub-$5k entry, no chart data, placeholder `$1` rows.

## Win (2× hit)

**`is_win = true`** when **peak MC ≥ 2× entry MC** (ATH since call on GeckoTerminal pool price candles x on-chain supply) and **not** `is_rug`.

`winAudit.sustainedForWin` / chart sustain is informational only (optional 5m close); it does **not** gate the win badge.

## Rug

**`is_rug`** when current MC ≤ **30%** of entry (or low-liquidity collapse rules in `evaluateCallerRug`).

## Peak

Highest **mcap** (GeckoTerminal price candle x Helius on-chain supply; peak refresh every `CALLER_PRICE_REFRESH_MINUTES`, default 15, for calls up to 14 days old and not rugged) since `called_at`, capped at `CALLER_MAX_PEAK_MULTIPLE` (default 150×). Tracking raises peak for **`CALLER_TRACKING_DAYS`** (default 7), then `tracking_status = completed`.

## Leaderboard

- **Rank** after **`CALLER_MIN_QUALITY_CALLS_FOR_RANK`** measured calls (default **5**, like calls.team “measured” threshold).
- **Alpha score** blends win rate, avg peak, volume, rug/high-risk penalty (`compute_alpha_score` in SQL).
- Period tabs recompute from calls in-window (same measured definition).

## API

`GET /api/callers/config` → `marketRules` + `winMultipleThreshold`.

## SQL

Run **`sql/callers_industry_rules_v7.sql`** once so DB rank gate and `quality_calls` match defaults.

## Data sources (no-birdeye, Dec 2026)

| What | Source |
|---|---|
| Call-time entry, peak, chart | GeckoTerminal public API pool OHLCV (main pool by reserve, pre-migration pool stitched in), price x Helius on-chain supply |
| Current MC + liquidity | DexScreener (best pair where the mint is the base token), MC = price x on-chain supply |
| Current price backup | Jupiter Price API v3 (when DexScreener has no pair) |
| Supply, mint/freeze authority | Helius RPC (`HELIUS_API_KEY`) |

`GET /api/callers/config` → `priceTrackingRule: "geckoterminal_pool_mcap"`, `priceDataSource: "geckoterminal"`.
Rules above are unchanged. Empty candles → nothing is written (row stays unpriced / unchanged).
