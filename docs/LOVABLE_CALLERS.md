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

Period list + labels: `GET /api/callers/config` → `leaderboardPeriods[]` (`id`, `label`, `cacheSeconds`). Stats for windows shorter than `all` are recomputed from published calls in that window (rank resets per period).

Columns: Rank, Caller (avatar, handle, platform icon, verified badge), Alpha Score pill, Calls, Win Rate, Avg Peak, Rug Rate, actions (drawer + share).

### Live feed

`GET /api/callers/feed?wallet=&verified=true&confluence=true`

Poll every 30–60s when Alpha Pro + **Live feed** toggle on (default **on** for Alpha).

**User preferences (localStorage):** `callersLiveFeed` (default true if Alpha), `callersSound` (default true) — user can turn both off in UI.

- `feedLocked` → blur row + unlock CTA
- Links when unlocked: `postUrl`, **`dexscreenerUrl` (primary chart)**, optional `jupiterUrl` (swap aggregator — not exclusive). RHIVE holder CTA uses Jupiter USDC→RHIVE only.

### Profile drawer

`GET /api/callers/by-handle/:handle?wallet=`

### Submit call

`POST /api/callers/calls`  
Body: `{ handle, platform, token_ca, post_url, called_at? }`  
Rate-limited — show friendly errors.

### Claim verified badge

Auth + `POST /api/callers/claim`  
`{ handle, walletAddress }` — links profile wallet, sets `isVerified` if ≥ 250K $RHIVE.

### Share scorecard

Client-side PNG (`html-to-image` or canvas): rank, alpha score, win rate, avg multiple, `raidhive.xyz/callers` watermark, Post to X + Download.

### Navbar

**Callers** link next to Bounties with small **ALPHA** badge → `/callers`.

---

## API field reference

See `docs/CALLERS_API.md`.

`utility.callerAnalytics` on `GET /api/rhive/config` includes mint + thresholds.

---

## Edge functions (not used)

Ingest + price updates run on **Render** (`POST /api/callers/calls`, cron every 5m). Do not deploy duplicate Supabase Edge Functions unless you intentionally split architecture.