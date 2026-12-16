# Caller price pipeline — do not send only 3 files

If your coder only has **`birdeye.ts`**, **`birdeyeCallMc.ts`**, and **`callerPriceTracker.ts`**, they are missing **half the system**. Nothing in those three files writes `tracking_status = 'untracked'` or updates the database.

## Required files (minimum)

| Phase | File | What it does |
|-------|------|----------------|
| Fetch | `birdeye.ts` | HTTP to Birdeye; liquidity gate on fetch |
| Chart | `birdeyeCallMc.ts` | Entry/peak from mcap OHLCV |
| Wrapper | `callerPriceTracker.ts` | Batch map for ingest + reconcile entry |
| **Apply** | **`callerCallTracking.ts`** | **`reconcileCallerCallPrices()` + `updateTrackingCallerCalls()` — cron every 5m; sets `untracked`, `quality_passed`, wins/rugs** |
| Rules | `callerMarketRules.ts` | $5k measured entry, 7d tracking |
| Helpers | `callerUntracked.ts`, `callerMcMath.ts` | Placeholder entry, merge peaks |
| Cron wire | `src/index.ts` (repo) | `updateTrackingCallerCalls()` inside maintenance cron |

Also in repo (not copied here): `callerAnalytics.ts` (refresh stats/ranks after reconcile), `src/lib/callerPublicApi.ts` (`priceUnavailable` when `tracking_status === 'untracked'`).

## Real problems visible in the “three files only” view

1. **`fetchBirdeyeTokensBatch` swallows failures** (`birdeye.ts`) — tokens that fail liquidity/mcap throw inside `fetchBirdeyeToken`; batch catches and omits them. Without `callerCallTracking.ts` you cannot see that reconcile then sets **`skippedNoMarket`** and **`tracking_status = untracked`**.

2. **Double liquidity bar** — fetch requires liq ≥ `CALLER_MIN_POOL_LIQUIDITY_USD` (1k) or token is dropped entirely; `evaluateCallerMarketQuality` uses the same 1k for `qualityPassed` but **`CALLER_MIN_LIQUIDITY_USD` (10k)** only sets `isHighRisk`. Dead pump tokens often fail step 1 → everything looks “unpriced” on site.

3. **`qualityPassed` ≠ visible MC** — a token can be fetched but still become `untracked` in **`callerCallTracking.ts`** when `entry_mc < 5000` after OHLCV (line ~219). That logic is **not** in the three fetch files.

4. **Silent Birdeye errors** — `birdeyeGet` returns `null` on non-OK responses (401 bad API key, rate limit). Batch yields empty map → **all calls untracked** with no surfaced error to the UI.

5. **No pool selection** — `pairAddress` is always `null`; docs/UI that still say “pick pool” are wrong. Qualification is token-level mcap + liquidity + age.

6. **New submits vs cron** — `resolveMcForNewCallerCall` (`callerPriceTracker.ts`) prices one call; **launch seed rows** stay on Dex MC until cron/reconcile runs with Birdeye.

## Where `untracked` is set (in `callerCallTracking.ts`)

- No Birdeye snapshot for CA → `untracked`, `quality_passed = false`
- After pricing: `entryLooksUnpriced(entryMc) || entryMc < 5000` → `untracked`
- Cron entry: `updateTrackingCallerCalls()` → `reconcileCallerCallPrices({ maxAgeDays: 365 })`

## Ops

- Render: `BIRDEYE_API_KEY` must be valid (401 = all untracked).
- One-shot: `CALLER_REPAIR_POOL_MC=true` then remove.
- Admin: `POST /api/admin/callers/reconcile-prices` with optional `repairPoolMc: true`.