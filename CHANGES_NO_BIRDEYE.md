# no-birdeye — caller pricing without Birdeye (17 Dec 2026)

Base: the uploaded raidhive-callers-full (commit 282b099, fixed8 + fixed9). Nothing was deployed. No database, live site or X change was made.

Birdeye was too expensive, so it is removed completely. Caller pricing now uses:

| What | Source | Cost |
|---|---|---|
| Call-time entry, peak, chart | **GeckoTerminal** public API pool OHLCV (USD price) × on-chain supply | free, no key (~30 req/min) |
| Current MC + liquidity | **DexScreener** (batch, 30 mints per request), MC = price × on-chain supply | free |
| Current price backup | **Jupiter Price API v3** (lite-api.jup.ag), when DexScreener has no pair | free |
| Supply, mint/freeze authority | **Helius RPC** (your existing paid key, `HELIUS_API_KEY`) | already paid |

Choice: Birdeye is **deleted**, with no fallback flag. Keeping both paths would have meant duplicating the whole type and reconcile plumbing. The old files are still in the original upload zip if you ever need them.

## Env vars
- **Set (already set):** `HELIUS_API_KEY`. This is the same variable the backend already requires, and it is now also used for token supply. Nothing new is required.
- **Remove:** `BIRDEYE_API_KEY`. It is no longer read, and leaving it set does no harm.
- **New, all optional (defaults shown):**
  - `GECKOTERMINAL_MIN_INTERVAL_MS=2500`: gap between GeckoTerminal requests (≈24/min)
  - `GECKOTERMINAL_MAX_RETRIES=4`: retries on 429/5xx/network errors, with exponential backoff (honours Retry-After; a 429 pauses the whole queue)
  - `GECKOTERMINAL_BASE_URL=https://api.geckoterminal.com/api/v2`
  - `CALLER_PRICE_REFRESH_MINUTES=15`: background price/peak refresh interval
  - `CALLER_PEAK_REFRESH_MAX_AGE_DAYS=14`: candle peak refresh only for calls up to this age
  - `CALLER_PEAK_REFRESH_FROM_CHART=true`: `false` means peaks only rise from live MC, as with Birdeye
  - `CALLER_CHART_PASS_BUDGET_SECONDS=600`: chart work per pass; rows left over wait for the next pass

## SQL
- **NEW `sql/callers_no_birdeye_spot_sources_v14.sql`** (C13 in SQL_RUN_ORDER.md): widens the `spot_mc_source` check constraint to allow `jupiter` (and `geckoterminal`). `birdeye` stays allowed for old rows. It does not touch any price.
  If you don't run it, the backend still works: a row that would get a Jupiter spot MC is written with no spot MC instead ("MC not verified").

## Files changed
| File | Change |
|---|---|
| src/services/birdeye.ts | **Deleted** |
| src/services/birdeyeCallMc.ts | **Deleted** |
| src/services/geckoTerminal.ts | **NEW.** GeckoTerminal client: one paced queue, 429/5xx retry with backoff, token→pool lookup (pools where the mint is the BASE token, highest reserve first, cached 6 h), paged OHLCV, in-memory per-pool candle cache with **incremental** fetch (only candles after the last cached one), stitching of a pre-migration pool (pump.fun bonding curve) with the main pool |
| src/services/heliusMint.ts | **NEW.** Helius `getMultipleAccounts` (jsonParsed, 100 mints per call): supply, decimals, mint/freeze authority, cached 6 h |
| src/services/chartCallMc.ts | **NEW** (replaces birdeyeCallMc.ts). Same candle analysis: entry = open at/after the post, close/sustained-high peak, fake-peak guards, confirmed-wick fallback, optional 1m refinement. Candles are GeckoTerminal price × supply. Adds `chartPeakForPricedCall` (background peak refresh, see below) |
| src/services/callerMarketData.ts | **NEW** (replaces birdeye.ts snapshot). DexScreener batch → Jupiter backup → snapshot {MC, price, liquidity, pair, pair age, source, supply, authorities}; `evaluateCallerMarketQuality` unchanged |
| src/services/callerPriceTracker.ts | Uses the new modules; exports `CALLER_PRICE_TRACKING_RULE = "geckoterminal_pool_mcap"`, `CALLER_PRICE_DATA_SOURCE = "geckoterminal"` and a new tracking note |
| src/services/callerCallTracking.ts | Chart from GeckoTerminal; spot sources `dexscreener` / `jupiter`; background candle peak refresh for tracked calls; per-pass chart time budget (`chartDeferred`); fallback write if v14 is not run; new result counters `chartPeakRefreshed` and `chartDeferred`; no redundant second DexScreener call when the batch already answered |
| src/services/callerPriceCron.ts | Own schedule (every CALLER_PRICE_REFRESH_MINUTES, one pass at a time) + repair pass sharing the lock |
| src/services/dexscreenerMc.ts | `fetchDexScreenerPairsBatch` (/tokens/v1/solana, 30 per request, retry on 429/5xx) and pair helpers; same pair-selection rule as fixed9 |
| src/services/jupiterPrice.ts | `fetchJupiterPricesBatch` (price v3, 50 ids, returns liquidity); RHIVE price function unchanged |
| src/index.ts | Caller pricing removed from the 5-minute maintenance cron and given its own per-minute check that runs every 15 min. `CALLER_REPAIR_POOL_MC` boot repair uses the shared lock |
| src/config.ts | `BIRDEYE_API_KEY` removed; new optional env vars above |
| src/lib/callerPublicApi.ts | Accepts spot source `jupiter` (`selectionRule: "jupiter_spot"`) and legacy `birdeye`; priced rows report `selectionRule: "geckoterminal_pool_mcap"`; Birdeye wording removed |
| src/routes/callers.ts | `/config`: `priceTrackingRule: "geckoterminal_pool_mcap"`, `priceDataSource: "geckoterminal"`, new disclaimer/trackingNote text |
| src/lib/callerUntracked.ts | Comment only |
| scripts/reconcile-caller-prices.ts, scripts/import-callers-launch.ts | Comments only |
| sql/callers_no_birdeye_spot_sources_v14.sql, sql/SQL_RUN_ORDER.md | New migration (C13) |
| .env.example | `BIRDEYE_API_KEY` removed, new optional vars documented |
| docs/CALLERS_MARKET_RULES.md, CALLERS_API.md, CALLERS_LAUNCH_QA.md, CALLERS_V1_HARDENING.md, LOVABLE_CALLERS.md | Birdeye → new sources; rules unchanged |
| export/callers-handoff/backend-birdeye/ → backend-pricing/ | Handoff copy replaced with synced copies of the new pipeline + PRICE_PIPELINE.md; README_FOR_CODER.md updated |

## Rules kept (unchanged)
Win = peak MC ≥ 2× entry and not rug. 5-minute sustain is audit-only. Measured = quality passed + entry ≥ $5,000 + not placeholder. Rank needs 5 measured calls. A placeholder entry (≤ 2) shows as null with `priceUnavailable`. Spot provenance: source recorded, `spot_mc_at` ≤ 180 min, current ≥ $100. Entry-mismatch rebasing (CALLER_CHART_ENTRY_MISMATCH_RATIO 1.5, ≤ 14 days, `entryRebased` counts only when a different chart open is written) now uses the GeckoTerminal-derived open. Empty candles mean nothing is written. Prices are never invented. Public page loads never call a price API.

## Rate limiting / load
- All GeckoTerminal requests go through one queue (≥ 2.5 s apart) with retry and backoff. A 429 pauses the whole queue.
- Pool lists are cached 6 h. Candles are cached per pool and timeframe and refreshed incrementally. Supply is cached 6 h.
- Flat/unpriced re-charts keep the existing cooldown (`CALLER_CHART_RETRY_COOLDOWN_MINUTES`, 6 h; ×4 after the tracking window). Transport errors don't stamp the cooldown, so the row is retried on the next pass.
- Candle peak refresh covers only tracked calls that are not placeholder, not untracked, not rugged, and ≤ 14 days old, at most once per refresh interval.
- DexScreener: 1 request per 30 tokens per pass. Jupiter: 1 per 50 tokens without a Dex pair. Helius: 1 RPC call per 100 mints (then cached).

## Behaviour differences to expect
1. **Market cap basis.** MC = USD price × on-chain total supply (burns excluded). For pump.fun-style tokens this matches circulating MC and DexScreener within a few %. For tokens with locked or vesting supply, it is closer to FDV than to Birdeye's circulating MC.
   Background peak refresh applies the chart's peak **multiple** to the stored entry, so old Birdeye-basis rows are not inflated. The 1.5× mismatch rule can still rebase old entries that differ by more than that on the first re-chart (check `entryRebased`).
2. **Peaks are now also raised from candles** (every 15 min, calls ≤ 14 days, not rugged), not only from the live MC snapshot. Short spikes between snapshots are now caught, so some calls may newly reach 2× (wins). The same fake-peak guards apply. Set `CALLER_PEAK_REFRESH_FROM_CHART=false` to turn this off.
3. **Refresh every 15 min instead of every 5 min**, and it no longer runs inside the maintenance cron.
4. **`pair_address`** on priced rows is now filled with the DexScreener pair (Birdeye always left it null).
5. **1m entry refinement** (flat calls ≤ 72 h) now covers the first ~33 h after the call (2 pages of 1m candles) instead of up to now. Peaks after that are still caught from the 5m candles.
6. Liquidity is the best DexScreener pair's liquidity (Birdeye used token-level liquidity). For Jupiter-only tokens it is Jupiter's liquidity. Below $1k liquidity, a Jupiter price never raises a peak and is never shown as spot MC.
7. Tokens priced only by Jupiter have no symbol/name from the price source (the stored symbol/name are kept).
8. PUMPC (checked live 17 Dec, read-only): calls at 15:38 UTC open ≈ $142k and 17:37 UTC ≈ $237k on the PumpSwap pool, peak ≈ $439k, current ≈ $5.2k, so **rug, not a win** (matches fixed9's expectation). A call before migration (15:05 UTC) is priced from the pump.fun bonding-curve pool.

## Deploy steps
1. Supabase SQL editor: run `sql/callers_no_birdeye_spot_sources_v14.sql`.
2. Render: remove `BIRDEYE_API_KEY`. Keep `HELIUS_API_KEY`. Optionally set the new vars (defaults are fine).
3. Deploy: `npm ci && npm run build`, start `node dist/index.js` (unchanged).
4. Watch the logs for `[callers] price refresh: …` (updated, chartPeaks, chartPeakRefreshed, chartDeferred, entryRebased, geckoterminal requests, 429s). The first pass starts within about 1 minute of boot.
5. Optional one-shot re-chart of everything: set `CALLER_REPAIR_POOL_MC=true`, restart, wait for "repair reconcile complete", then **remove** the variable. Or run `POST /api/admin/callers/reconcile-prices {"repairPoolMc":true}`.
   With about 300 calls this makes a few hundred GeckoTerminal requests at 2.5 s each, so expect 10–20 minutes. Targeted: `CALLER_REPAIR_CAS=<mint>`.

## Verification done (offline / read-only)
- `npm run typecheck` and `npm run build` pass.
- Live read-only GETs against GeckoTerminal (token pools, pool OHLCV with `token=<mint>`, pump.fun bonding-curve pool OHLCV), DexScreener `/tokens/v1/solana`, Jupiter `lite-api.jup.ag/price/v3` (returns usdPrice + liquidity), and Solana RPC `getTokenSupply` / `getAccountInfo` jsonParsed (same JSON-RPC shapes as Helius) for PUMPC and $RHIVE.
- Harness run of `reconcileCallerCallPrices` with a stubbed Supabase and live APIs:
  - PUMPC row stored at 22,734 → entry 142,318 / peak 438,907 / rug / `entryRebased: 1`.
  - Unpriced PUMPC row → `dexscreener_spot` 5,168.
  - Unpriced $RHIVE row (Jupiter only, $33 liquidity) → spot cleared.
  - Tracked row → peak raised by the candle multiple.
  - The API mapping gives the expected `selectionRule` values.
- Helius itself was not called (no key on this machine). The public Solana RPC was used with the same request shapes.
