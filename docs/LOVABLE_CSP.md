# Content-Security-Policy — www.raidhive.xyz (Lovable + Cloudflare)

Ship **Report-Only** first, watch the browser console / CSP reports for a day, then enforce.

## Where to set headers

Lovable does not always expose CSP in app code. Prefer **Cloudflare** → your zone → **Rules** → **Transform Rules** → **Modify response header**:

- **When:** Hostname equals `www.raidhive.xyz` (and optionally `raidhive.xyz` redirect host)
- **Set:** `Content-Security-Policy-Report-Only` (then swap to `Content-Security-Policy`)

If Lovable adds a `public/_headers` or `vercel.json` `headers` block later, use the same policy string.

## Report-Only policy (paste as one line)

Replace `YOUR-SUPABASE-REF` if the project ref changes (`ngqemmmzfwnbhrktlydw` today).

```
default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self' https://x.com https://twitter.com; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://www.google-analytics.com https://telegram.org https://oauth.telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' data: https:; connect-src 'self' https://rb-d5yp.onrender.com https://YOUR-SUPABASE-REF.supabase.co wss://YOUR-SUPABASE-REF.supabase.co https://api.mainnet-beta.solana.com https://login.x.com https://x.com https://api.x.com https://www.google-analytics.com https://region1.google-analytics.com https://www.googletagmanager.com; frame-src 'self' https://oauth.telegram.org https://telegram.org https://x.com https://twitter.com; worker-src 'self' blob:; manifest-src 'self'; upgrade-insecure-requests
```

### Notes

- **`unsafe-inline` (scripts)** — common for Vite/Lovable bundles until you move to nonces. Removing it without a build nonce will break the app.
- **Analytics** — only needed after cookie consent; if GA is off, drop the `googletagmanager` / `google-analytics` hosts from `script-src` and `connect-src`.
- **Solana RPC** — if the app uses a custom Helius URL in `VITE_SOLANA_RPC_URL`, add that host to `connect-src`.
- **Supabase** — anon key reads still hit `*.supabase.co`; money must go through `VITE_API_URL` only.
- **`token.raidhive.xyz`** — navigation is not `connect-src`; only add if the main app `fetch`es that origin.

## Enforce

When Report-Only is clean:

1. Duplicate the rule with header name `Content-Security-Policy`.
2. Remove Report-Only (or keep both briefly).

## Optional hardening

| Header | Value |
|--------|--------|
| `X-Frame-Options` | `SAMEORIGIN` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=()` |

(Cloudflare may already send HSTS / `X-Content-Type-Options` — do not duplicate conflicting values.)

## Verify

```bash
curl -sI https://www.raidhive.xyz/ | grep -i content-security
```

In the browser: sign-in with X, browse home, leaderboard, book-banner modal, Telegram widget (when live), wallet connect — confirm **no CSP violations** in devtools.

**Launch sequence:** ship **Report-Only** first → exercise the app + fix violations → ping backend/chat to re-check → only then duplicate the rule as enforcing `Content-Security-Policy`.