# Early Adopters — launch checklist (SQL, Render, Lovable)

Production site: `https://www.raidhive.xyz/early-adopters`  
API: `https://rb-d5yp.onrender.com` (Render auto-deploy from `main`)

---

## Part 1 — Supabase SQL

### A) Never ran Early Adopters

1. Open **Supabase → SQL Editor**.
2. Paste and run the full file: **`sql/early_adopters_module.sql`** (repo path under `raidhive-backend/`).
3. Confirm no errors (objects are `IF NOT EXISTS` / idempotent where possible).

### B) Already ran an older `early_adopters_module.sql`

1. Run **`sql/patch_early_adopters_used_transactions_purpose.sql`** so beta balance deposits can record `purpose = ea_beta_balance`.
2. If `ea_*` tables are missing, run the full **`sql/early_adopters_module.sql`** again (safe for existing tables).

### C) Verify

```sql
select to_regclass('public.ea_invites'), to_regclass('public.ea_founder_beta_balances');

select pg_get_constraintdef(oid)
from pg_constraint
where conrelid = 'public.used_transactions'::regclass
  and conname = 'used_transactions_purpose_check';

select proname from pg_proc where proname = 'ea_apply_beta_payout';
```

You should see both tables, a `purpose_check` that includes `ea_subscription` and `ea_beta_balance`, and `ea_apply_beta_payout`.

---

## Part 2 — Render environment variables

In **Render → your API service → Environment**:

| Variable | Value (production) |
|----------|-------------------|
| `X_OAUTH_CLIENT_ID` | From X Developer Portal app |
| `X_OAUTH_CLIENT_SECRET` | Same app |
| `EARLY_ADOPTERS_OAUTH_CALLBACK` | `https://www.raidhive.xyz/early-adopters/oauth/callback` |
| `EARLY_ADOPTERS_REWARDS_ENABLED` | **`false`** for v1 (reputation-only) |
| `EA_BETA_REWARDS_WALLET_ADDRESS` | **Separate Solana wallet** for founder beta-reward top-ups when v2 is on (not revenue / not escrow) |

**X app settings**

- Callback / redirect URL must include exactly:  
  `https://www.raidhive.xyz/early-adopters/oauth/callback`
- OAuth 2.0 scopes needed for follower count + identity (as already used by `earlyAdoptersOAuth`).

Leave `EARLY_ADOPTERS_REWARDS_ENABLED` unset or `false` until Lovable Step 7 QA passes.

---

## Part 3 — Deploy backend

Standard **add → commit → push → Render auto-deploy**: **`docs/RENDER_DEPLOY.md`**.

```bash
cd /Users/donaldomondi/RaidHive/RBack/raidhive-backend
npm run build
git add -A
git commit -m "$(cat <<'EOF'
Your message here.
EOF
)"
git push origin main
```

Watch Render **Logs** until the service is live (~1–3 min).

### Post-deploy API smoke (no auth)

```bash
BASE=https://rb-d5yp.onrender.com/api/early-adopters

curl -sS "$BASE/config" | jq .
# expect oauthConfigured: true after Render env is set

curl -sS -o /dev/null -w "%{http_code}\n" "$BASE/founder/gate"          # 401
curl -sS -o /dev/null -w "%{http_code}\n" -X POST "$BASE/subscription/quote"  # 401
curl -sS -o /dev/null -w "%{http_code}\n" "$BASE/founder/beta-balance" # 401 (not 404)
curl -sS -o /dev/null -w "%{http_code}\n" \
  "$BASE/invites/00000000-0000-0000-0000-000000000000/report"           # 401 (not 404)
```

`404` on `beta-balance` or `report` means the new commit is not deployed yet.

---

## Part 4 — Lovable (frontend) — paste one step at a time

Do **not** change bounty launch, campaign escrow, or public grading flows. Only Early Adopters routes under `/early-adopters/*`.

---

### Step 1 — Mobile layout (blocker)

```
Fix Early Adopters mobile/narrow viewport layout on www.raidhive.xyz.

Problem: At ~390px width, the EA shell (and sometimes the main column) sits in a narrow left strip (~25–35% width) with empty space on the right. Desktop (~1280px+) looks fine.

Scope: EarlyAdopters layout wrapper and any EA-specific grid/flex (sub-nav "FOUNDERS / TESTERS", content column). Match the rest of RaidHive: full-width content with sensible padding on small screens; sub-nav may wrap or scroll horizontally but must not shrink the main column to a fixed narrow sidebar width.

Do not change global bounty pages except shared layout tokens if the bug is in a shared root layout.

Verify in preview: /early-adopters, /early-adopters/directory, /early-adopters/invites, /early-adopters/apply at 390px and 768px.
```

---

### Step 2 — Overview / auth first paint (optional polish)

**Browser QA:** In a real browser, auth resolves and the UI updates (sign-in CTA or gate). Automated tools that read HTML without running JS may still see old placeholder text in the **first response** — that is not an infinite client bug.

```
Avoid "Loading your account…" in the server/first HTML for EA routes unless auth is truly unknown. Use client-only bootstrap or a neutral skeleton until the auth hook reports ready.

First paint on EA pages should not imply a stuck account load. (Site-wide "Loading advertisements" in the banner strip is OK and out of EA scope.)
```

---

### Step 3 — Terms: rewards section from config (blocker)

```
On /early-adopters/terms-founders and /early-adopters/terms-testers, the "Rewards" section shows "Loading the current reward terms…" forever even though GET /api/early-adopters/config succeeds.

Fetch config once (reuse existing EA config query). When reputationOnly / rewardsEnabled === false, render static v1 copy (missions are reputation/track record only; no USDC on invites; subscription is separate from bounty escrow). When rewardsEnabled === true, render the USDC beta-wallet / minimum reward / reserve-on-accept terms.

Remove infinite loading when config has loaded.
```

---

### Step 4 — EA config banner + OAuth

```
Wire Early Adopters availability banner to GET /api/early-adopters/config:
- oauthConfigured === false → keep "Early Adopters service sign-in is not configured yet" (dev/staging only; hide or soften in prod once OAuth is live).
- reputationOnly → "Tester missions are reputation/track record (v1) — not USDC bounties."

Tester apply X OAuth: start from GET /api/early-adopters/oauth/x/start (authenticated), redirect to authorizationUrl; callback route /early-adopters/oauth/callback exchanges code/state with backend then returns user to apply status.

Ensure EARLY_ADOPTERS_OAUTH_CALLBACK on Render matches this callback URL exactly (www.raidhive.xyz).
```

---

### Step 5 — Accept invite error mapping (v2-ready)

```
When POST /api/early-adopters/invites/:id/respond with decision accept returns 409:

If response JSON has code === "EA_INSUFFICIENT_BETA_BALANCE" OR error message includes "Insufficient beta rewards balance", and the invite compensation_type is usdc, show a founder-facing message to top up the beta rewards wallet (/early-adopters/rewards) before the tester can accept.

Do not show that message for reputation_only invites.
```

---

### Step 6 — Rewards page when v1 (rewards off)

```
/early-adopters/rewards: when config.rewardsEnabled is false, do not spin on "Loading Early Adopters settings…". Show short copy: reputation-only v1 — beta USDC wallet is not active yet; link to founder terms. Optionally hide nav link to Rewards until rewardsEnabled is true, or keep route with clear disabled state.

When rewardsEnabled is true, load GET /api/early-adopters/founder/beta-balance for signed-in founders.
```

---

### Step 7 — Signed-in QA (you)

After Steps 1–6 and backend OAuth + SQL:

1. **Founder** (≥2 campaigns ≥150 USDC): gate → quote → intent → USDC confirm → directory → invite (reputation only).
2. **Tester**: X OAuth apply → wait for admin approve on `/admin` (preview SIWS).
3. **Tester** accept → messages → submit report → founder approve/reject → ratings.
4. Re-check mobile on invite thread UI.

Admin EA queue: see `LOVABLE_ADMIN.md` (preview only).

---

## Part 5 — When to enable USDC rewards (v2)

1. Complete Step 7 on production with `EARLY_ADOPTERS_REWARDS_ENABLED=false`.
2. Set `EARLY_ADOPTERS_REWARDS_ENABLED=true` on Render; redeploy.
3. Confirm `GET /config` shows `rewardsEnabled: true`.
4. Re-run Lovable Step 3 terms + Step 6 rewards + one USDC invite accept with beta balance top-up.

---

## Quick reference

| Item | URL / path |
|------|------------|
| Founder terms | `/early-adopters/terms-founders` |
| Tester terms | `/early-adopters/terms-testers` |
| OAuth callback | `/early-adopters/oauth/callback` |
| API prefix | `/api/early-adopters/*` |
| Admin EA | `/api/admin/early-adopters/*` |

API details: **`docs/EARLY_ADOPTERS_API.md`**.