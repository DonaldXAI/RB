# Callers — V1.1+ backlog (documented at V1 kickoff)

Ship **after** hardened V1 is live. Product approved to plan now; engineering not blocked.

---

## SEO & sharing

- Public routes: `/callers`, `/callers/@handle` (Lovable).
- **OG meta** per handle: rank, alpha score, win rate, watermark image (static or edge-generated).
- **Canonical URL** on scorecard PNG + X intent text.
- `sitemap.xml` include `/callers`.

---

## Cross-product (RaidHive bounties)

- Bounty/founder dashboard: optional “**Tracked on Callers**” if `token_ca` matches campaign project mint (future).
- No auto-ingest from bounty launch in V1.1 unless founder opts in.

---

## DexScreener / price resilience

- If Dex API fails: keep last `current_mc`, set `pricesStale: true` on feed response.
- UI banner: “Market data delayed.”
- Cron backoff + alert admin if &gt; 1h stale on &gt; N tracking calls.

---

## Privacy (EU / global)

- Public data: handles, public post URLs, on-chain CAs (not wallet addresses of visitors).
- Logged-in submitters: `profile_id` stored; privacy policy addendum for Caller Analytics.
- Report flow: store reporter `profile_id` for abuse only.

---

## Metrics (internal)

Track weekly:

| Metric | Source |
|--------|--------|
| `/callers` sessions | GA / Vercel analytics |
| Alpha wallets (≥250K) | `/api/callers/access` logs aggregate |
| Bond volume locked / burned | DB + treasury |
| Pending queue age | `caller_calls.status=pending` |
| Reports | `caller_reports` count |
| Reject rate | admin actions |

---

## Staging

- **Render:** preview service or branch env with `CALLERS_SHOW_DEMO=true`.
- **Supabase:** staging project or same DB with demo flag only (prefer separate project if budget allows).
- Lovable preview → staging `VITE_API_URL`.

---

## Feed session token (V1.1)

- `POST /api/callers/feed-session` (auth) → `{ feedToken, expiresAt }`.
- Poll `GET /api/callers/feed` with `Authorization: Bearer` or `x-callers-feed-token`.
- Removes wallet spoofing and simplifies rate limits.

---

## X post CA verification (V1.1)

- oEmbed or X API read of `post_url`; extract base58 CAs; compare to `token_ca`.
- Mismatch → auto-pending even on handle match.

---

## Web push (optional V1.2)

- PWA + permission prompt for Alpha users.
- V1 stays in-tab toast + optional sound only.

---

## Featured / founder slots (V2)

- RHIVE or USDC for pinned “project mention” — not V1.1.