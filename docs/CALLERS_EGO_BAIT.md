# Callers — ego-bait / launch quality bar

## What must be true before @-mentioning KOLs

1. **Supabase:** launch fixups applied; `callers_stats_refresh_v2.sql` applied.
2. **Render:** latest backend deployed (strict per-CA Dex, MC merge, peak windows).
3. **Reconcile on production:** `POST /api/admin/callers/reconcile-prices` or `npm run reconcile:caller-prices` with production `.env` — wait until `skippedNoDex` stabilizes.
4. **Spot-check 5 handles** on `/callers/by-handle/...`: symbol matches Dex for CA, MC not $1, no dead rows on profile.
5. **Default UI period:** 7d or 24h (not All) until peaks are credible.

## What we guarantee (V1)

- Token **symbol + MC** from **that call’s mint** on DexScreener (not ticker guessing).
- **Peak ≥ current**; cron/reconcile lifts peak when price runs.
- **Dead / untracked** calls (MC &lt; $250, no Dex) **hidden** from profile/feed.
- **Tracked / unclaimed** labeling; avatars; no internal bios.
- **Rug** when current ≤ 30% of entry; **win** only if peak ≥ 2× entry (5m sustain) and not rugged.

## Honest limits (say this to KOLs if asked)

- Dex has **no historical MC at post timestamp**. Entry is our **first reliable Dex snapshot** after the call (or ingest time for new submits).
- **Peak** uses live MC plus Dex **% change windows** (1h/6h/24h) — not a full ATH archive. Multiples improve as we track live and after V1.1 archival.

## V1.1 (perfect multiples)

- Snapshot MC every 5m per published call → true running peak.
- Optional paid indexer / chart API for backfill on seed cohort.
- Share cards + `@handle` OG meta for X ego-bait.