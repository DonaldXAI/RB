# Early Adopters — security hardening checklist

## 1) API rate limits (Render — deployed with backend)

| Limiter | Route | Cap |
|---------|--------|-----|
| `eaOAuthStartLimiter` | `GET /oauth/x/start` | 12 / 15 min per user |
| `eaOAuthCallbackLimiter` | `GET /oauth/x/callback` | 40 / 15 min per IP |
| `eaApplyLimiter` | `POST /apply` | 6 / hour per user |
| `eaMessageLimiter` | `POST /invites/:id/messages` | 40 / 15 min per user |
| `eaWebhookLimiter` | `POST /api/webhooks/early-adopters` | 30 / min per IP |

Plus global **300 / 15 min** per IP on all routes.

## 2) Supabase RLS explicit deny (run once in SQL Editor)

After `sql/early_adopters_module.sql`, run:

**`sql/early_adopters_rls_explicit_deny.sql`**

This adds `client_no_access` policies on all `ea_*` tables for `anon` and `authenticated`. Render `service_role` is unchanged.

## 3) Lovable — paste when hardening frontend

```
Early Adopters frontend security (www.raidhive.xyz):

1) CSP: keep headers per docs/LOVABLE_CSP.md (connect-src includes Render API + Supabase).

2) Report screenshots: only send https URLs to POST .../reports (max 10). In UI:
   - Render links with rel="noopener noreferrer" and target="_blank".
   - Do not use dangerouslySetInnerHTML for report body; plain text or sanitized markdown only.
   - Optional: only allow screenshot hosts you control (e.g. Supabase storage bucket) — reject other domains client-side before submit.

3) Beta top-up: verify deposit-intent betaRewardsWallet === GET /config betaRewardsWallet before wallet tx (already agreed).

4) Never put X_OAUTH_CLIENT_SECRET, EA_WEBHOOK_SECRET, or SERVICE_ROLE in VITE_* env.

5) All ea_* data via VITE_API_URL only — no Supabase client reads on ea_ tables.
```

## 4) EA subscription webhook secret

If you use `POST /api/webhooks/early-adopters` (alternative to browser `subscription/confirm`):

```bash
openssl rand -hex 32
```

Render → `EA_WEBHOOK_SECRET=<value>`

Request header: `Authorization: Bearer <same value>`

If unset, webhook returns **401** (by design).

## 5) Manual security QA (before major launch)

- [ ] Incognito cannot call directory without founder JWT + subscription (403).
- [ ] Supabase SQL editor as `authenticated` cannot `select * from ea_invites`.
- [ ] OAuth callback rejects tampered `state`.
- [ ] Replay same tx signature on subscription confirm → 409.
- [ ] Message with `@handle` or `t.me/` → 400.
- [ ] Report with `http://` screenshot URL → 400.
- [ ] Rate limit: burst OAuth start → 429.
- [ ] Admin EA routes require SIWS escrow wallet.

Optional: third-party pen test on `www` + Render API.