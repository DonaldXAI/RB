# Callers full module — review snapshot

## Latest production fixes (deploy batch)

| Item | Where |
|------|--------|
| Softer alpha rug/high penalties (avoid all-0 ranked boards) | `callers_alpha_score_v9.sql`, `callerLeaderboardPeriod.ts` |
| Leaderboard + **All** period: sort all rows by alpha; rank badge only if ≥5 measured | `aggregateLeaderboardFromCalls`, `loadAllTimeLeaderboard` |
| `rankedCallerCount`, `maxAlphaScore`, `chartLeaderCount` on leaderboard API | `routes/callers.ts` |
| Don’t flatten peak when call-time liquidity untrusted / after chart | `sanitizeUntrustedPeak` |
| Re-chart flat peaks even if `chart_backfill_attempted_at` set | `shouldUseChartBackfill` |
| Treat sub-$10k / 50×+ wicks as fake peaks (クマ) | `peakLooksFake` |

## Pre-deploy fixes in this zip (latest)

| Item | Where |
|------|--------|
| Chart when `peak_mc === entry_mc` (current may differ; Squirrel/BI/BEAT) | `birdeyeCallMc.ts` `callNeedsChartPeakBackfill` |
| One-shot OHLCV backfill (`chart_backfill_attempted_at` only on chart entry) | `callerCallTracking.ts` + `sql/callers_chart_backfill_attempted_v8.sql` |
| Timed leaderboard lists all callers in window; rank blank until 5 measured | `callerLeaderboard.ts`, `callerLeaderboardPeriod.ts` |
| Peak cap + fake peak discard without live Birdeye; chart without live snapshot | `callerCallTracking.ts`, `birdeyeCallMc.ts` |
| OHLCV close spike filter; peak/win require call-time liquidity | `birdeyeCallMc.ts`, `callerUntracked.ts` |
| `quality_passed` / `entry_liquidity_usd` frozen at call time | `callerCallTracking.ts` |
| Re-import seeds entry placeholder until chart | `import-callers-launch.ts` |
| Chart Dex flat rows (entry=peak=current) | same `callNeedsChartPeakBackfill` |
| New seed: `peak_mc = 0`, `current_mc = entry` | `scripts/import-callers-launch.ts` |
| Fake peaks when entry < $5k (LAURA, クマ) | `callerUntracked.ts` `peakLooksFake` |
| Birdeye must not overwrite scraped symbol/name | `callerCallTracking.ts` |
| Win badge not gated on `quality_passed` | `callerPublicApi.ts` |
| Win >= $5k entry | `callerCallTracking.ts` `recomputeWinState` |
| Clanker / 67 / WONDER by CA at import | `TOKEN_LABEL_BY_CA` in import script |
| Restore labels in DB (optional SQL) | `sql/callers_token_labels_from_scrape.sql` |
| v5 deprecated, v7 last | `sql/SQL_RUN_ORDER.md` |
| 5m sustain = audit only | `docs/CALLERS_V1_HARDENING.md`, `/config` `winSustainAuditOnly` |

## Prior commits included

- `82ca78f` — OHLCV wick filter, chart replaces stored peak, PUMPC restore
- `3899a27` — visibility, Birdeye failure keeps MC, feed limits

## You asked not to deploy yet

No Render/Supabase steps required to review this zip. When you deploy later: run **v8** before the new backend, then **v7 last**, skip v5 & pumpc fixup, optional label SQL if needed.

