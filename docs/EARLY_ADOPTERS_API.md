# Early Adopters API

Base: `GET/POST /api/early-adopters/*` on Render. **No Supabase client reads** for `ea_*` tables.

## Env (Render)

| Variable | Purpose |
|----------|---------|
| `X_OAUTH_CLIENT_ID` / `SECRET` / `EARLY_ADOPTERS_OAUTH_CALLBACK` | Tester apply X OAuth |
| `EA_WEBHOOK_SECRET` | `Authorization: Bearer …` on subscription webhook |
| `EARLY_ADOPTERS_REWARDS_ENABLED=true` | USDC rewards + `ea_apply_beta_payout` (default off) |
| `EA_BETA_REWARDS_WALLET_ADDRESS` | **Required for v2 deposits** — SPL USDC for founder beta-reward top-ups (not `REVENUE_WALLET_ADDRESS`) |

Subscription USDC: **$250/mo** standard, **$200/mo** with RHIVE Silver+ at payment → **`REVENUE_WALLET_ADDRESS`**.

Beta reward top-ups → **`EA_BETA_REWARDS_WALLET_ADDRESS`** (ledger tracks per-founder balance; pays testers on approve).

Launch steps: **`docs/EARLY_ADOPTERS_LAUNCH.md`**.

`GET /config` when v2 wallet is set: `betaRewardsWalletConfigured: true` and `betaRewardsWallet` (public SPL destination for beta top-ups only).

## Founder

- `GET /api/early-adopters/founder/gate` — qualifying bounties + subscription
- `GET /api/early-adopters/founder/beta-balance` — balance / reserved / available (v2; safe when rewards off)
- `POST …/founder/beta-balance/deposit-intent` / `…/confirm` — requires `EARLY_ADOPTERS_REWARDS_ENABLED=true`
- `POST /api/early-adopters/subscription/intent` → pay treasury → `POST …/subscription/confirm` `{ publicRef, txSignature }`
- `POST /api/webhooks/early-adopters` — same confirm via Bearer secret
- `GET /api/early-adopters/directory?niche=&device=&available=true&minApproval=90`
- `POST /api/early-adopters/invites` — `testerUserId` from directory entry

## Tester

- `GET /api/early-adopters/oauth/x/start` → browser → callback
- `POST /api/early-adopters/apply` — requires linked wallet activity + **≥ `RHIVE_EA_APPLY_MIN_USD` (default $100) $RHIVE** on profile wallet at submit (fresh on-chain)
- `GET /api/early-adopters/apply/status` — includes `rhiveApply`, `canSubmitApplication`, `xOAuthConnected`
- `GET /api/early-adopters/invites?role=tester`
- `POST /api/early-adopters/invites/:id/respond` `{ decision: accept|decline }` — on insufficient beta pool: `409` + `code: EA_INSUFFICIENT_BETA_BALANCE`
- `GET /api/early-adopters/invites/:id/report` — read submitted report
- `POST …/reports`, `POST …/reports/decide`, messages, ratings on invite id

## Admin (SIWS)

- `GET /api/admin/early-adopters/applications?status=pending`
- `POST /api/admin/early-adopters/applications/:id/review` `{ decision, reason? }`
- `POST /api/admin/early-adopters/reports/:inviteId/override`

SQL: `sql/early_adopters_module.sql` (step **6d** in `sql/SQL_RUN_ORDER.md`).