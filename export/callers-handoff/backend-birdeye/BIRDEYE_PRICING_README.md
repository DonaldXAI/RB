# Birdeye caller pricing (backend)

Repo paths (this folder is a copy for your coder):

| File | Role |
|------|------|
| `birdeye.ts` | Fetch token market cap, liquidity, creation time; **minimum liquidity gate** before a token is priced at all; `evaluateCallerMarketQuality()` for rank vs high-risk |
| `birdeyeCallMc.ts` | Birdeye **mcap OHLCV** for entry/peak at `called_at` |
| `callerPriceTracker.ts` | Caller-facing wrapper (`fetchCallerTokenPricesBatch`, new-call MC resolve) |
| `callerCallTracking.ts` | Cron reconcile: batch Birdeye → update DB, `untracked` when no Birdeye or `entry_mc < 5000` |
| `solanaMint.ts` | Valid Solana mint regex |
| `callerMarketRules.ts` | Product thresholds (5k entry, 1k liq, 5 calls for rank) |
| `callerUntracked.ts` | Placeholder / fake peak helpers |

## Birdeye endpoints used

- `GET /defi/v3/token/market-data` — mcap, liquidity, price
- `GET /defi/v3/token/meta-data/single` — symbol/name
- `GET /defi/token_creation_info` — token age (minutes since create)
- `GET /defi/v3/ohlcv?chart_type=mcap` — entry/peak history

Header: `X-API-KEY`, `x-chain: solana`

## Qualification (not a single “pool” — token-level mcap)

1. **Must fetch** (`fetchBirdeyeToken`): valid mint, mcap > 0, **liquidity ≥ `CALLER_MIN_POOL_LIQUIDITY_USD`** (default **1000**) or fetch throws → reconcile marks **untracked**.
2. **`qualityPassed`** (counts toward leaderboard stats): liquidity ≥ **`CALLER_MIN_POOL_LIQUIDITY_USD`** (1000) **and** token age ≥ **`CALLER_MIN_PAIR_AGE_MINUTES`** (default **60**).
3. **`isHighRisk`**: liquidity < **`CALLER_MIN_LIQUIDITY_USD`** (default **10000**) **or** age below min.
4. **Measured / tracked row** (reconcile): after chart MC, **`entry_mc >= 5000`** and not placeholder; else **`tracking_status = untracked`**.
5. **Rank on leaderboard**: ≥ **`CALLER_MIN_QUALITY_CALLS_FOR_RANK`** measured calls (default **5**).

## Render env

```
BIRDEYE_API_KEY=...
CALLER_MIN_POOL_LIQUIDITY_USD=1000
CALLER_MIN_LIQUIDITY_USD=10000
CALLER_MIN_PAIR_AGE_MINUTES=60
CALLER_MIN_QUALITY_CALLS_FOR_RANK=5
```

`pairAddress` in API is often null — selection rule is `birdeye_token_mcap`, not a specific AMM pool.