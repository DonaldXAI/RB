# Callers V1 — locked decisions (implementation contract)

**Confirmed by product:** Model **B** submit, **replace** draft schema, **admin-only** X/post verify for now, **admin Telegram** alerts for moderation.

---

## 1. RHIVE submit bond (business + safety)

### Recommendation: **Yes — bond required on every call submit**

| Path | Bond | On publish | On reject |
|------|------|------------|-----------|
| **X handle match** (auto-publish) | Lock **2,500 $RHIVE** before row created | **Return 100%** to submitter after publish | **50% burn / 50% treasury** |
| **No X match** (pending) | Same lock | **Return 100%** on admin approve | Same on spam reject |

**Why all submits:** Stops free data farming and call spam; every write touches $RHIVE; auto-publish still has skin in the game until published.

### Escrow wallet

- New Render env: **`RHIVE_CALLER_BOND_ESCROW_WALLET`** — dedicated Solana address (not USDC escrow, not user payouts).
- Use a **team-controlled** wallet (ideally separate from daily ops; document in internal runbook).
- **V1 flow:** Client SPL transfer → `POST /api/callers/calls` includes `bondTxSignature` → server verifies via Helius (mint, amount, destination, sender = linked profile wallet, confirmed).

### Env defaults (tune after you confirm mint/decimals)

| Variable | Recommended |
|----------|-------------|
| `RHIVE_CALLER_SUBMIT_BOND_TOKENS` | `2500` (UI amount, human) |
| `RHIVE_CALLER_SUBMIT_BOND_BURN_PCT` | `50` (on reject) |
| `RHIVE_CALLER_ALPHA_MIN_TOKENS` | `250000` |
| `RHIVE_CALLER_FEED_DELAY_MINUTES` | `60` |
| `CALLER_MIN_LIQUIDITY_USD` | `10000` |
| `CALLER_MIN_PAIR_AGE_MINUTES` | `60` |

### Token decimals

- Read **on-chain** `mint decimals` at runtime for bond verification (don’t hardcode 6/9).
- You confirm `RHIVE_MINT_ADDRESS`; API exposes `mint` + `bondAmountUi` in `GET /api/callers/config`.

### Safety

- No bond → **no** `caller_calls` row.
- Admin reject requires **reason code** (spam, scam, wrong CA, impersonation) for audit.
- Treasury receives rejected bond remainder; optional weekly report alongside buyback ops.

---

## 2. Submit model B + bond on both paths

**Yes — Model B with bond on both paths** (see table above).

- **Auto-publish when:** signed in, `profile.x_username` normalized == `handle`, DexScreener quality pass, bond verified.
- **Else:** `status: pending` → admin approve/reject (Telegram alert).
- **Anonymous:** not allowed to submit (must sign in + link wallet for bond).

---

## 3. X / post verification — minimum bar (V1)

**Admin-only for post truth** (your choice). V1 minimum bar:

1. Valid Solana **CA** + DexScreener **quality gates**
2. Valid **HTTPS** `post_url` format (X or t.me); **not fetched**
3. **Auth + linked wallet + bond tx**
4. **Handle match** for auto-publish only (no proof post body contains CA)

**V1.1:** oEmbed or X API CA extraction; until then admin is source of truth for disputed calls.

---

## 4. Legal & takedown (recommendation)

| Item | V1 action |
|------|-----------|
| **Disclaimer** | Persistent on `/callers`: not advice; community/pending calls; MC via DexScreener |
| **ToS** | Add bullet: no automated scraping/resale; bond forfeiture on abuse |
| **Takedown** | `POST /api/callers/reports` → row flagged; **Telegram admin** + SIWS admin queue |
| **Impersonation** | Claim requires X match; unclaimed labeled; admin can hide caller |
| **Scam CA** | Admin reject + `rejected` reason `scam`; optional hide from feed |
| **Channel** | Do **not** auto-post caller CAs to `@RaidHive` without separate founder policy |

---

## 5. Alpha Pro + anti-scrape (recommendation)

| V1 | V1.1 |
|----|------|
| **Linked `profiles.wallet_address` only** (session auth). No `?wallet=` for Alpha. | Short-lived **`feedToken`** (15 min) after on-chain check for polling |
| On-chain balance ≥ 250K refreshed at most every **5 min** per user | Same |
| **Confluence** + real-time fields **API-enforced** for Alpha only | — |

---

## 6. Operations (admin for now)

- **Alerts:** New `pending` call + new `report` → `ADMIN_TELEGRAM_CHAT_ID` (same ops chat as support).
- **Message includes:** call id prefix, handle, CA (truncated), submitter profile id, link to admin action hints.
- **SLA:** Best-effort; no public SLA V1.
- **Admin routes:** SIWS `POST /api/admin/callers/calls/:id/approve|reject` (reject triggers bond split).

---

## 7. Mint & decimals

- You **confirm** `RHIVE_MINT_ADDRESS` on Render (expected `63F3fcfy…`).
- Server uses **parsed mint decimals** for bond verification and display.
- Jupiter RHIVE CTA uses same mint from config.

---

## 8. Migration strategy

**Yes — one new migration:** `sql/callers_v1_hardening.sql`

- Drops or alters draft `callers` / `caller_calls` / `caller_stats` if present.
- Adds: `status`, bond fields, `is_demo`, split verified flags, reports table, etc.
- **Do not** re-run old `callers_leaderboard.sql` on prod after hardening ships.

---

## 9. Live alerts UX (V1)

- **Alpha Pro:** user-toggle **Live feed** (default **on** when Alpha).
- **Sound on new call:** default **on**; both stored in `localStorage` (`callersLiveFeed`, `callersSound`).
- **Browser tab only** V1 — no web push until PWA (see V1.1 doc).

---

## 10. Prod seed data (recommendation)

- Add column **`callers.is_demo` / `caller_calls.is_demo`**.
- Seed rows stay **`is_demo = true`**.
- **Public API excludes** `is_demo` unless `CALLERS_SHOW_DEMO=true` on Render (default **false** for prod).
- **Staging:** set `CALLERS_SHOW_DEMO=true` for Lovable QA.
- After launch: delete demo via admin or SQL when you have real volume.

---

## 11. V1.1 documented now (not blocking code)

See **`CALLERS_V1_1_BACKLOG.md`**.

---

## 12. Rollout

1. Run `sql/callers_v1_hardening.sql`
2. Deploy Render env (mint, bond escrow, thresholds, `CALLERS_SHOW_DEMO`)
3. `GET /api/callers/config` → `enabled: true`
4. Lovable `/callers` + strip KickoffIQ
5. User-toggle live/sound for Alpha

---

## Quick answers (your checklist)

| Question | Answer |
|----------|--------|
| Bond all submits? | **Y** |
| Model B? | **Y** |
| X verify V1 | **Admin-only** (handle match auto-publish only) |
| Alpha linked wallet V1 | **Y**; feed token **V1.1** |
| Prod seed | **Keep with `is_demo`, hidden in prod API** |
| Replace draft schema? | **Y** — single hardening migration |
| Admin alerts | **Y** — Telegram |