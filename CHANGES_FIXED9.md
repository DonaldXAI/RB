# fixed9 — remaining callers production fixes (16 Dec 2026)

Base: fixed8 (raidhive-callers-full). Nothing was deployed. No database, live site, or X change was made.
Live API was checked read-only at 16:03 UK (Europe/London): PUMPC and the 7 untracked rows were unchanged from 15:50.

## Root causes

### 1. PUMPC still shows 22,734 → 22,734 (1.0×, rug)
- **22,734 is not a call-time price.** It is the market cap of DexScreener's pump.fun **bonding-curve** pair
  `39aiZVxgpMs85cPSfNPGTnQoGSjduPN8MwRmaSCSLZR4`, which has been frozen since the token graduated. The pumpswap pool
  `G6atVUTVxXR4SHpumH9k798FdTVZyEpcxtoiiXJCSEse` was created on 15 Dec at 15:09 UTC. That frozen pair is the stored `pair_address` on all 6 rows.
- The 6 calls were posted on 15 Dec between 15:38 and 17:37 UTC. DexScreener's pumpswap 24h change (−96.8% at 15:46 UK and
  −97.85% at 16:05 UK on 16 Dec, against today's ~$5.2k) implies an MC of about **$160k–$240k** at the call times. Birdeye's own chart
  gave an entry of **195,950** on 15 Dec (live2 snapshot). The calls bought near the top, and the token then fell ~97%.
- So the old **104,349 "peak" (4.59×) was never real.** It was measured against the wrong 22,734 basis and is still below the real
  call-time MC. fixed9 does **not** restore it.
- **Why fixed8 left the rows flat:** fixed8 keeps a stored non-placeholder entry when the chart is flat ("no churn"). It changes
  the entry only when the chart shows a trusted rise. Live still has entry 22,734, so on the live DB the chart either
  (a) did not run, (b) returned no candles, or (c) was flat from the call-time open. In (a), the cooldown was probably stamped by a pass
  between running v12 and the deploy, or v12 was not run. In (c), fixed8 kept 22,734 by design. This was reproduced offline: fixed8
  with a flat chart that opens at 195,950 still writes 22,734 / 22,734. It cannot be split between (a), (b) and (c) without Birdeye
  or DB access.

### 2. Untracked rows show a "DexScreener" spot MC that is not from DexScreener
- DexScreener has **no pairs** for max, Pikku, BEAT 5EvE, Vibed HNRQ, Vibed 7E88, or NOVA. The values shown (0.77, 1713.88, 1176.09, **1**, 1079.77, 1205.60)
  are old `current_mc` values in the DB: stale Birdeye values, or the seed placeholder 1. The deployed API, which has the
  `dexscreener_spot`/`spotCurrentMcOnly` code that is not in fixed8, labels **any** stored current on an untracked row as Dex spot.
  The current value has no source recorded, so the API cannot tell real Dex spot apart from junk.
- The `pair_address` values on these rows belong to **other tokens** (checked on DexScreener at 16:05 UK):
  `46XS2F…` = WONDER (S5v3Yn…pump) pumpswap pool, shown on TRANSLAN and max; `12y22N…` = BEAT 3yEaii…pump pool, shown on Pikku and BEAT 5EvE;
  `H9kmtg…` = HAMX pool, shown on Vibed HNRQ and NOVA; `7QGTzq…` = another Vibed (3maK8…) pool, shown on Vibed 7E88. These pairs were present since live6, so they came from older code or data and not from this deploy.
  fixed8 only set a Dex pair when `pair_address` was empty, so it never replaced them. TRANSLAN's real pair is meteoradbc
  `3NKib1WgpzdKm1jPqsibWCUSaa916gS7HxyL5HPq9ZUv`.

## Files changed (same layout as raidhive-callers-full)
| File | Change |
|---|---|
| src/services/callerCallTracking.ts | Chart entry mismatch rule; spot provenance; cross-token pair overwrite; stale current cleared; `tokenCas` filter; `select("*")` |
| src/lib/callerPublicApi.ts | Spot MC shown only with recorded provenance and freshness; emits `spotCurrentMcOnly` + `dexscreener_spot`/`birdeye_spot` (same names the live frontend reads) |
| src/services/dexscreenerMc.ts | Extra guard: the chosen pair's base token must be this mint |
| src/config.ts | New env: `CALLER_CHART_ENTRY_MISMATCH_RATIO` (1.5), `CALLER_SPOT_MC_MAX_AGE_MINUTES` (180), `CALLER_SPOT_MC_MIN_USD` (100) |
| src/cli/reconcileCallerPricesCli.ts | `CALLER_REPAIR_CAS=<mint>[,…]` for a targeted repair |
| src/routes/adminCallers.ts | `POST /reconcile-prices` accepts `tokenCas: string[]` |
| sql/callers_spot_provenance_pumpc_v13.sql | NEW: `spot_mc_source`, `spot_mc_at`, `spot_mc_pair_address`; clears stale current and wrong pairs on unpriced rows; PUMPC re-chart |
| sql/callers_pumpc_unverified_entry_v13b.sql | NEW, OPTIONAL: marks PUMPC unpriced only if Birdeye has no OHLCV |
| sql/SQL_RUN_ORDER.md | C12 and C12b added |
| export/callers-handoff/backend-birdeye/{callerCallTracking,dexscreenerMc}.ts | Re-synced copies |

## Code behaviour
1. **Mismatch rule.** When Birdeye OHLCV returns a call-time open that differs from the stored entry by more than 1.5× in either
   direction, the chart open becomes the entry, even if the chart is flat. This applies only to calls up to 14 days old (5m candles). The peak resets to the
   chart (old peak was on the wrong basis). Counted as `entryRebased`. No price is ever invented: with no candles, nothing changes.
2. **Spot provenance.** For an unpriced (placeholder) entry, `current_mc` is written only from a Birdeye snapshot with pool
   liquidity ≥ $1k, or from a DexScreener Solana pair whose base token is this mint. Junk values under $100 are dropped. The source, time and pair are saved,
   and `pair_address` is **overwritten** with that pair (or set to null). If neither source has a market, `current_mc = 0` and the pair is null (`spotCleared`).
3. **API.** An unpriced row shows a current MC only if `spot_mc_source` is set, `spot_mc_at` is no more than 180 minutes old, and the value is at least $100.
   Otherwise `currentMc: null`, `spotCurrentMcOnly: false`, `poolAddress: null` ("MC not verified"). The field names match the live
   bundle index-ChQ-Fpt-.js, so no frontend change is needed.
4. Robust to the extra live code: reconcile writes the `spot_mc_*` fields only when the row has those columns. If v13 has not been run, it keeps
   working, and the API then shows no spot MC on any untracked row (including TRANSLAN) until v13 is run.

## What to run (in order)
1. SQL: `sql/callers_spot_provenance_pumpc_v13.sql`, **before** deploying.
2. Merge the files above into the backend and deploy. If your deployed `callerPublicApi.ts` / `callerCallTracking.ts` already
   has your own `dexscreener_spot` code, **replace** that block with the fixed9 version. Do not keep both: the old rule
   ("untracked + current > 0 ⇒ Dex spot") is the bug.
3. Targeted PUMPC repair (Render shell, after the deploy):
   `CALLER_REPAIR_POOL_MC=true CALLER_REPAIR_CAS=tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc node dist/cli/reconcileCallerPricesCli.js`
   or `POST /api/admin/callers/reconcile-prices {"repairPoolMc":true,"tokenCas":["tBCWSK2tXFbCAhXTRFMG5sBdmb4XPVBe8AdSSWpumpc"]}` (admin auth).
   Do **not** set `CALLER_REPAIR_POOL_MC` as a permanent service env var.
4. Only if PUMPC still shows entry 22,734 after step 3 (Birdeye returned no candles): run `sql/callers_pumpc_unverified_entry_v13b.sql`.

## Expected after deploy
- PUMPC (6 calls): entry = Birdeye call-time open (expected around $160k–$240k; the exact value comes from Birdeye), peak = chart peak or entry,
  current ~$5.1k, **rug**, about 1.0–1.5×, not a win. If Birdeye has no candles: still 22,734 until v13b, then "MC not verified" / untracked.
- TRANSLAN: current ~$22.8k, `dexscreener_spot`, pool `3NKib1…` (no longer WONDER's 46XS2F…), still untracked.
- max, Pikku, BEAT 5EvE, Vibed HNRQ, Vibed 7E88, NOVA: no current MC, "MC not verified", no pool, no "Untracked/Spot (Dex)" badge
  (the live frontend shows that badge only when `spotCurrentMcOnly` is true).
- The reconcile result JSON adds `entryRebased` and `spotCleared`. Other flat calls (fixed8 counted 97) are re-charted on their normal
  6h cooldown. Any whose stored entry differs from Birdeye's call-time open by more than 1.5× will be re-based too. Check `entryRebased` after
  the first full pass. Set `CALLER_CHART_ENTRY_MISMATCH_RATIO` higher (for example 3) to make the rule stricter.

## Verification (offline only)
- Harness with stubbed Supabase, Birdeye and DexScreener (real live17 Dex JSON for TRANSLAN, PUMPC and max); results:
  - fixed8, flat chart opening at 195,950: PUMPC stays at 22,734 (reproduces live). TRANSLAN keeps pool 46XS2F; max current stays 0.77.
  - fixed9, same: PUMPC entry 195,950 / peak 195,950 / rug, `entryRebased: 1`. Chart with a rise: entry = chart open, peak = chart peak, rug.
    No candles: unchanged (22,734). Cooldown not cleared and no repair: not re-charted (expected; that is why v13 and the targeted repair exist).
  - TRANSLAN → 22,825.26 dexscreener_spot, pair 3NKib1. max and Vibed HNRQ → current 0, API null. A spot value 4h old → hidden.
  - Without the v13 columns: reconcile still runs, and the API hides spot on all untracked rows.
- Typecheck (partial repo, missing modules): fixed9 adds no new kind of error. The one extra error is the same existing
  `body is unknown` knock-on from the missing zod/parseBody module in adminCallers.ts.
- The 195,950 / 160k–240k numbers in the harness are test inputs taken from the evidence above. They are not written anywhere in the code or SQL.
