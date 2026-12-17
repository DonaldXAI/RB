# Caller price pipeline (no Birdeye): send the whole folder

These are copies of the files in `src/`. The copies in `src/` are the source of truth.

| Phase | File | What it does |
|-------|------|----------------|
| Rate-limited client | `geckoTerminal.ts` | GeckoTerminal public API: one paced queue (GECKOTERMINAL_MIN_INTERVAL_MS), 429/5xx retry with backoff, pool lookup (base side = mint, cached 6 h), OHLCV pages, in-memory incremental candle cache, stitching of pre-migration pools (pump.fun bonding curve → PumpSwap) |
| Supply | `heliusMint.ts` | Helius RPC getMultipleAccounts (jsonParsed): supply, decimals, mint/freeze authority, cached 6 h |
| Chart | `chartCallMc.ts` | Entry and peak from GeckoTerminal candles × supply (same analysis as the old birdeyeCallMc.ts); `chartPeakForPricedCall` = background peak refresh |
| Live MC | `callerMarketData.ts` | DexScreener batch (30 mints/request) → Jupiter Price v3 backup; MC = price × on-chain supply |
| Live helpers | `dexscreenerMc.ts`, `jupiterPrice.ts` | HTTP to DexScreener / Jupiter |
| Wrapper | `callerPriceTracker.ts` | Ingest/approve pricing + public constants (`geckoterminal_pool_mcap`) |
| **Apply** | **`callerCallTracking.ts`** | **`reconcileCallerCallPrices()`**: writes entry/peak/current, untracked, quality, win/rug, spot provenance |
| Schedule | `callerPriceCron.ts` | Background pass every CALLER_PRICE_REFRESH_MINUTES (default 15), one at a time; repair shares the lock |
| Rules | `callerMarketRules.ts`, `callerUntracked.ts`, `callerMcMath.ts` | Unchanged |

Public routes (`callerPublicApi.ts`, `routes/callers.ts`) only read the DB. They never call a price API.

## Ops
- Env: `HELIUS_API_KEY` (already required). Remove `BIRDEYE_API_KEY`.
- One-shot repair: `CALLER_REPAIR_POOL_MC=true` (optionally `CALLER_REPAIR_CAS=<mint>`) then remove it.
- Admin: `POST /api/admin/callers/reconcile-prices`.
