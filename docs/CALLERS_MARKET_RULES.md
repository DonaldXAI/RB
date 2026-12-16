# Callers — market-style rules (V1)

**Your uploaded caller list** stays in Supabase (`callers`, `caller_calls` from launch seed / ingest). Birdeye only **re-prices** existing rows (MC, win, rug) — it does not replace handles, posts, or CAs.

Aligned with common Solana caller boards ([calls.team methodology](https://calls.team/methodology/), [XSCAN scoring](https://www.xscan.wtf/docs/scoring), similar hit-rate UIs).

## Measured call

Counts toward **hit rate**, **avg peak**, and **rank** when all are true:

- Published, not demo
- Birdeye-priced (`tracking_status` ≠ `untracked`, `entry_mc` ≥ **$5,000**)
- `quality_passed` (liquidity ≥ `CALLER_MIN_POOL_LIQUIDITY_USD`, default **$1k**; stricter **$10k** → `is_high_risk` chip only)

Excluded from stats: sub-$5k entry, no Birdeye data, placeholder `$1` rows.

## Win (2× hit)

**`is_win = true`** when **peak MC ≥ 2× entry MC** (ATH since call on Birdeye mcap OHLCV) and **not** `is_rug`.

`winAudit.sustainedForWin` / chart sustain is informational only (optional 5m close); it does **not** gate the win badge.

## Rug

**`is_rug`** when current MC ≤ **30%** of entry (or low-liquidity collapse rules in `evaluateCallerRug`).

## Peak

Highest Birdeye **mcap** since `called_at`, capped at `CALLER_MAX_PEAK_MULTIPLE` (default 150×). Tracking raises peak for **`CALLER_TRACKING_DAYS`** (default 7), then `tracking_status = completed`.

## Leaderboard

- **Rank** after **`CALLER_MIN_QUALITY_CALLS_FOR_RANK`** measured calls (default **5**, like calls.team “measured” threshold).
- **Alpha score** blends win rate, avg peak, volume, rug/high-risk penalty (`compute_alpha_score` in SQL).
- Period tabs recompute from calls in-window (same measured definition).

## API

`GET /api/callers/config` → `marketRules` + `winMultipleThreshold`.

## SQL

Run **`sql/callers_industry_rules_v7.sql`** once so DB rank gate and `quality_calls` match defaults.