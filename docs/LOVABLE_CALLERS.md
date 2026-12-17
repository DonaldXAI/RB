# Lovable: `/callers` Verified KOL Leaderboard + remove KickoffIQ

**Backend (Render):** `VITE_API_URL` — **do not** write `callers` tables from the browser.

Run SQL once: `sql/callers_leaderboard.sql` (step **7d** in `sql/SQL_RUN_ORDER.md`).

Set Render: `RHIVE_MINT_ADDRESS=63F3fcfyxN29bunho5QgB1vWpkwCCRQs2ToFYhwbjupx`

---

## Remove KickoffIQ everywhere

Search repo copy for: `Kickoff`, `KickoffIQ`, `kickoffiq`, old ecosystem partner links.

- **Navbar / footer / token page:** $RHIVE is utility for **RaidHive Bounties + Verified Caller Analytics** only.
- Remove KickoffIQ nav items, footer links, and “ecosystem” tiles.
- Token page CTA: Bounties + **Callers** + Jupiter swap (no Kickoff).

---

## Route `src/pages/Callers.tsx`

Dark Web3 UI (existing Tailwind + shadcn). React Router path: `/callers`.

### Config bootstrap

On mount:

- `GET /api/callers/config`
- If connected wallet: `GET /api/callers/access?wallet=<base58>`
- `GET /api/rhive/config` optional for shared mint copy

### Holder status bar

| Tier | Rule (from API) |
|------|-----------------|
| Free | `alphaPro === false` — full leaderboard, feed items with `feedLocked: true` for calls &lt; **1h** (`feedDelayMinutes` from API) |
| Alpha Pro | `tokenBalance >= alphaProMinTokens` (250,000 $RHIVE) — live feed, verified-only + confluence filters |

CTA: `jupiterSwapUrl` from config — *Hold 250K $RHIVE for Real-Time Alerts*

### Leaderboard

`GET /api/callers/leaderboard?period=30m|1h|4h|12h|24h|7d|30d|all&verified=true&platform=x|telegram&q=`

Period list + labels: `GET /api/callers/config` → `leaderboardPeriods[]` (`id`, `label`, `cacheSeconds`). **Build period tabs from this array** — do not hardcode.

**Default selected period:** `all` — use `GET /api/callers/config` → `defaultLeaderboardPeriod` (omit `?period=` on first load). Persist user choice in `localStorage` key `callersLeaderboardPeriod`.

Stats for windows shorter than `all` are recomputed from published calls in that window (rank resets per period).

Columns: Rank, Caller (avatar, handle, platform icon, verified badge), Alpha Score pill, Calls, Win Rate, Avg Peak, Rug Rate, actions (drawer + share).

**API order (important):** `GET /api/callers/leaderboard` returns `entries` sorted by **`alpha_score` descending** (`leaderboardSort: "alpha_score_desc"`). Rows with `stats.rank !== null` are ranked (≥ `minQualityCallsForRank` measured calls); unranked callers can appear **above** ranked ones when their alpha is higher.

**Strength column:** `strength = stats.alphaScore / maxAlphaScore` where `maxAlphaScore` comes from the same leaderboard response (not hardcoded 100). If `maxAlphaScore` is null or 0, show a dash — do **not** use row index.

**“Ranked callers” summary card:** use `rankedCallerCount` from the leaderboard response — **not** `entries.length`.

**Alpha Score leaders chart:** take the top **`chartLeaderCount`** callers (8) by sorting `entries` by `stats.alphaScore` descending (same order as the table). Do **not** chart the first 8 table rows by index when sort differs from alpha (legacy bug).

**Avg Peak column:** if `stats.avgPeakMultiple === null`, show **—** (never `0.00x`, never fake `1.00x`). If number, format e.g. `2.4x`.

**Footer micro-copy:** show `disclaimer` from config under the table (`priceDataSource: "geckoterminal"`). Add an info icon or “How we track” popover using `trackingNote` from the same config response. Do **not** say DexScreener in page hero — MC is Birdeye; chart link may still use `dexscreenerUrl`.

### Live feed

`GET /api/callers/feed?wallet=&verified=true&confluence=true`

Poll every 30–60s when Alpha Pro + **Live feed** toggle on (default **on** for Alpha).

**User preferences (localStorage):** `callersLiveFeed` (default true if Alpha), `callersSound` (default true) — user can turn both off in UI.

- `feedLocked` → blur row + unlock CTA
- Links when unlocked: `postUrl`, **`dexscreenerUrl` (primary chart)**, optional `jupiterUrl` (swap aggregator — not exclusive). RHIVE holder CTA uses Jupiter USDC→RHIVE only.

### Profile drawer + shareable URL

**Routes:**

- `/callers` — leaderboard + feed
- `/callers/@:handle` or `/callers/:handle` — deep-link opens same profile drawer/page (normalize `@` off handle before API)

`GET /api/callers/by-handle/:handle?wallet=` — profile **stats** are all-time from `caller_stats`; only the leaderboard endpoint takes `period`.

**Caller header:**

- Avatar from `avatarUrl` (fallback: initials)
- `@handle` + `displayName`
- If `claimed === false`: subtle pill **Tracked** + `profileLabel` text (“Tracked from public X posts, unclaimed”) — **not** “Joined RaidHive”
- If `claimed`: show `bio` when present; optional **Claim this profile** CTA → auth + claim flow
- Verified badges: `rhiveVerified`, `identityVerified` when true

**Caller stats row:** same null rules — `avgPeakMultiple === null` → **—**. Win rate / rug rate as % with 1 decimal max.

**Call history table:** render every call the API returns. When **`priceUnavailable: true`**, show symbol/CA/post/time; entry / peak / mult as **—** + chip “MC not verified” (do not hide the row). Exception: **`spotCurrentMcOnly: true`** (untracked Dex rescue) — show **`currentMc`** only with chip **“Spot (Dex)”**; keep entry/peak/mult as **—**. `priceTracking.selectionRule` is `dexscreener_spot` vs `birdeye_token_mcap`. When fully priced: entry/peak/current MC, **peakMultiple**, win/rug/high-risk chips. Chart link: **`dexscreenerUrl`**; post: **`postUrl`**. Compact MC: `$1.4K`, `$2.3M`.

**Share:** copy profile URL `https://raidhive.xyz/callers/@{handle}`; use Web Share API when available.

### Submit call

`POST /api/callers/calls`  
Body: `{ handle, platform, token_ca, post_url, called_at? }`  
Rate-limited — show friendly errors.

### Claim verified badge

Auth + `POST /api/callers/claim`  
`{ handle, walletAddress }` — links profile wallet, sets `isVerified` if ≥ 250K $RHIVE.

### Share scorecard

Client-side PNG (`html-to-image` or canvas): rank, alpha score, win rate, avg multiple (skip line if null), `raidhive.xyz/callers` watermark, Post to X + Download.

### Feed empty / marketing fallback

When `GET /api/callers/feed` returns few rows (free tier or quiet period), show 2–3 **house tiles** below feed — not KickoffIQ:

1. Hold 250K $RHIVE → Alpha live feed (`rhiveJupiterUrl` from config)
2. Claim your caller profile → `/callers` claim docs / wallet connect
3. Bounties → existing bounties route

### Launch checklist (frontend)

- [ ] Period tabs from `leaderboardPeriods` (`all` is first); default **`defaultLeaderboardPeriod`** (`all`)
- [ ] `avgPeakMultiple` null → **—** everywhere (leaderboard, drawer, scorecard)
- [ ] Tracked vs claimed labeling (`profileLabel`, no bio when unclaimed)
- [ ] Deep link `/callers/@handle`
- [ ] `trackingNote` visible once (tooltip), not buried
- [ ] Dex link primary on each call row
- [ ] No KickoffIQ anywhere (see top of doc)

### Navbar

**Callers** link next to Bounties with small **ALPHA** badge → `/callers`.

---

## API field reference

See `docs/CALLERS_API.md`.

`utility.callerAnalytics` on `GET /api/rhive/config` includes mint + thresholds.

---

## Edge functions (not used)

Ingest + price updates run on **Render** (`POST /api/callers/calls`, cron every 5m). Do not deploy duplicate Supabase Edge Functions unless you intentionally split architecture.