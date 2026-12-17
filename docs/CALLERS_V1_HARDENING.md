# Callers V1 — risks, voids, fixes (same product, stronger trust)

Your idea stays: **`/callers` leaderboard**, **Solana CA tracking**, **DexScreener MC**, **250K $RHIVE Alpha Pro**, **1h free feed delay**, **replace KickoffIQ** with *Bounties + Verified Caller Analytics*.

What changes is **honest labeling**, **proof layers**, **abuse controls**, and **token utility clarity** — not the core concept.

---

## Trust ladder (keep the brand, fix “verified” confusion)

| Level | Badge copy | Meaning | Your idea preserved |
|-------|------------|---------|---------------------|
| **Tracked** | — | Call listed; MC tracked from ingest | Public leaderboard + feed |
| **$RHIVE Verified** | Green wallet badge | Wallet holds ≥ 250K $RHIVE + claimed profile | Alpha Pro + “verified only” filter |
| **Identity Verified** | Blue check (optional V1.5) | RaidHive X login matches `handle` | “Real KOL” without faking Telegram @ |

**Fix void #3:** Never say “Verified KOL” alone — say **“On-chain call tracker”** with **“$RHIVE Verified”** for holders.

---

## Risk → fix map

### R1 — Not true verification (post URL vs CA)

| | |
|--|--|
| **Risk** | Anyone attributes any pump to any handle. |
| **Fix** | **Three-layer ingest** (maintains self-serve + automation): |
| 1 | **V1a (ship first):** Calls start as `status: pending_review` OR auto-publish only if submitter is **signed-in RaidHive user** with X username matching `handle` (normalized). |
| 2 | **V1b:** Store `submitted_by_profile_id`, IP hash, rate limits per user (not only IP). |
| 3 | **V1 (included):** X API or oEmbed fetch `post_url` → extract cashtags/CAs, compare to `token_ca`; mismatch → `rejected` + admin queue. |
| **Idea intact** | Still **post URL + CA + MC**; you add **“RaidHive-attested submit”** as the fast path and **queue** for the rest. |

**DB:** `caller_calls.status` → `pending` \| `published` \| `rejected` \| `tracking` \| `completed`  
**API:** `POST /api/callers/calls` requires auth for auto-publish; anonymous → `pending`.

---

### R2 — Caller identity / impersonation

| | |
|--|--|
| **Risk** | Fake `@handle` rows. |
| **Fix** | **Claim pipeline** (extends your claim modal): |
| 1 | User signs in with **X OAuth** (existing RaidHive). |
| 2 | `POST /api/callers/claim` body: `{ handle }` — server sets `callers.profile_id`, `callers.claimed_at` only if `normalize(profile.x_username) === normalize(handle)`. |
| 3 | Wallet link + ≥ 250K $RHIVE → `is_rhive_verified = true` (rename from vague `is_verified`). |
| 4 | Handles unclaimed: show as **“unclaimed — community tracked”**; only claimed rows get profile drawer “official”. |
| **Idea intact** | KOLs still **claim profile** with wallet; you add **X proof** so badge means something. |

**DB:** `callers.profile_id`, `callers.identity_verified_at`, split `is_rhive_verified` + `is_identity_verified`.

---

### R3 — Two meanings of “verified”

| | |
|--|--|
| **Fix** | UI + API fields: `rhiveVerified`, `identityVerified`. Filters: **$RHIVE Verified only** vs **All tracked**. |
| **Copy** | Hero: *“Verified on-chain call tracking”* = MC on-chain; badges spell out wallet vs identity. |

---

### R4 — 250K bar arbitrary / vs USD tiers

| | |
|--|--|
| **Fix** | **Document + configure:** |
| - Render: `RHIVE_CALLER_ALPHA_MIN_TOKENS` (default 250000). |
| - Optional: `RHIVE_CALLER_ALPHA_MIN_USD` fallback if you prefer one rule later. |
| - **`GET /api/rhive/utility`** → `callerAnalytics` block + link to `/callers`. |
| - One **“$RHIVE benefits”** table on token page: Eligibility recheck (USD hold), Bounty perks (Silver/Gold USD), **Callers Alpha (250K tokens)**. |
| **Idea intact** | 250K gate for **real-time feed** unchanged; clarity fixes confusion void. |

---

### R5 — Win / rug / MC manipulation

| | |
|--|--|
| **Fix** | **Quality gates at ingest** (DexScreener pair): |
| - Min **liquidity USD** (e.g. ≥ $10K) and min **pair age** (e.g. ≥ 1h) — env `CALLER_MIN_LIQUIDITY_USD`, `CALLER_MIN_PAIR_AGE_MINUTES`. |
| - Use **highest-liquidity Solana pair** only (already in worker). |
| - **Win:** peak MC ≥ **2×** entry on chart mcap (GeckoTerminal price x on-chain supply, ATH since call); **`CALLER_WIN_SUSTAIN_MINUTES` is audit-only**, not an `is_win` gate. |
| - **Rug:** keep 85% / 60m as *fast-rug flag*; add **`high_risk`** label if liquidity &lt; threshold at call time (not full rug). |
| - Show **entry liquidity** on call row so users judge thin pools. |
| **Idea intact** | Still **2x win**, **rug rate**, **alpha score** — computed on **filtered** calls only; score excludes `rejected`/`pending`. |

**DB:** `caller_calls.entry_liquidity_usd`, `pair_address`, `quality_passed boolean`.

---

### R6 — Ingest abuse / spam

| | |
|--|--|
| **Fix** | |
| 1 | Auth-required publish (above). |
| 2 | Per-user limits: e.g. 5 calls/day. |
| 3 | Dedupe: unique `(caller_id, token_ca, date_trunc('day', called_at))`. |
| 4 | Admin: `POST /api/admin/callers/calls/:id/{approve,reject}` SIWS. |
| 5 | Report: `POST /api/callers/reports` (auth) → flag for admin. |
| 6 | **$RHIVE submit bond** (see R8) — escrow per call until publish/reject. |
| **Idea intact** | Community can still **submit**; spam doesn’t hit public feed without passing rules. **All of the above ship in V1.** |

---

### R7 — Telegram weakness

| | |
|--|--|
| **Fix** | **V1:** TG calls allowed but labeled **“TG — unverified link”**; never Identity Verified from TG alone. |
| **V1.5:** TG only via **claimed** caller with `platform=telegram` + manual admin verify OR bot forward proof. |
| **Idea intact** | TG tab/filter remains; trust tiers differ by platform. |

---

### R8 — Weak $RHIVE sink (only hold)

| | |
|--|--|
| **V1 choice (best for $RHIVE):** **Submit bond** — not registration burn, not founder featured (those stay V2). |
| **Why bond wins** | Every serious submit **locks RHIVE**; approved → bond **returned**; spam reject → **50% burned / 50% to treasury** (configurable). Repeat usage vs one-time register. Complements **250K hold** (read) + **bond** (write). |
| **Defaults** | `RHIVE_CALLER_SUBMIT_BOND_TOKENS=2500` — lock in escrow SPL transfer to program/escrow wallet; `on-chain verify` on admin publish. |
| **Idea intact** | **250K hold** = Alpha Pro live feed; **bond** = skin-in-the-game on calls without paywalling the leaderboard. |

---

### R9 — KickoffIQ / narrative

| | |
|--|--|
| **Fix** | Lovable checklist: remove all Kickoff strings; footer **Bounties · Callers · Token · Support**; mint `63F3fcfy…` copy = **utility for Bounties + Caller Analytics**. |

---

### R10 — Legal / investment advice

| | |
|--|--|
| **Fix** | Persistent footer on `/callers`: self-reported links, third-party MC, not advice, DYOR. |
| No “guaranteed alpha”, “buy”, or “signals” in UI. |
| **Alpha Pro** = **data latency**, not **picks**. |

---

## Alpha score (keep formula, harden inputs)

Only **published + quality_passed** calls count.

```
alpha_score = clamp(
  (win_rate * 0.45)
  + (LEAST(avg_peak_multiple, 10) * 4)
  + (LEAST(total_calls, 50) * 0.3)
  - (rug_rate * 0.6)
  - (high_risk_rate * 0.4),
  0, 100
)
```

Publish formula on `/callers` — transparency builds trust.

---

## Product surfaces (unchanged routes)

| Your spec | Hardened behavior |
|-----------|-------------------|
| Hero + holder bar | Same tiers; copy fixes |
| Leaderboard filters | + `identityVerified`, `rhiveVerified`, `published` only |
| Live feed delay | **1h** free / **250K** live; blurred rows unchanged |
| Confluence filter | Same; only **published** calls |
| Submit modal | Auth → auto-publish if X match; else pending |
| Claim modal | X match + wallet 250K → badges |
| Share scorecard | Only for **claimed** callers; watermark + public URL |

---

## Trading links — not Jupiter-only

The product tracks tokens on **any Solana DEX** (data via **DexScreener**). UI should expose:

| Link | Use |
|------|-----|
| **DexScreener** | Chart + all pools for the **called token** (primary “where is it trading?”) |
| **Jupiter** | Convenience swap aggregator (one of many ways to trade) |
| **RHIVE Jupiter pair** | **Only** for the holder CTA: *“Hold 250K $RHIVE”* — `jup.ag/swap/USDC-<RHIVE_MINT>` |

Optional later: Raydium/Orca deep links per `pair_address` from ingest. **Drawer** = caller history; **scorecard** = share image; neither implies Jupiter exclusivity.

---

## Implementation order (V1 scope — locked)

1. **Copy + schema** (`rhiveVerified`, `identityVerified`, call `status`, quality, bond fields)  
2. **Auth ingest + dedupe + pending + X post CA check**  
3. **X claim binding + 250K badge**  
4. **Dex quality gates + peak 2× win rule (sustain minutes = audit only)**  
5. **Admin approve/reject + user reports + RHIVE submit bond**  
6. **Lovable** `/callers`, **1h delay**, multi-link CTAs, Kickoff removal  

---

## What to do with draft backend code

Align existing `sql/callers_leaderboard.sql` + `/api/callers/*` to this doc (status enum, auth ingest, split verified flags) before production push.

Draft code is a **skeleton**; this doc is the **contract** for V1 ship.

**Locked product/engineering decisions:** `CALLERS_V1_LOCKED_DECISIONS.md`  
**V1.1+ backlog (SEO, metrics, staging, etc.):** `CALLERS_V1_1_BACKLOG.md`