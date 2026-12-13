# security.txt — RaidHive + Cloudflare

Standard file: [RFC 9116](https://www.rfc-editor.org/rfc/rfc9116). Researchers expect:

- `https://www.raidhive.xyz/.well-known/security.txt`
- `https://raidhive.xyz/.well-known/security.txt` (redirect apex → www if needed)

Source in repo: **`static/.well-known/security.txt`**

Contact: **raidhive@proton.me**

---

## Option A — Lovable / static site (simplest if Cloudflare proxies www)

Copy into the frontend project:

```
public/.well-known/security.txt
```

(same contents as `static/.well-known/security.txt` in this repo)

Redeploy www. Confirm:

```bash
curl -sS https://www.raidhive.xyz/.well-known/security.txt
```

Cloudflare caches like any static file; purge cache after first deploy if needed.

Optional redirect **www** only (Cloudflare **Redirect Rules**):

- If URI Path equals `/security.txt` → 302 to `https://www.raidhive.xyz/.well-known/security.txt`

---

## Option B — Cloudflare Worker (no frontend deploy)

**Workers & Pages** → Create worker → attach route:

- Route: `www.raidhive.xyz/.well-known/security.txt`
- Route: `www.raidhive.xyz/security.txt` (same worker)

```javascript
const BODY = `Contact: mailto:raidhive@proton.me
Expires: 2027-12-13T23:59:59.000Z
Preferred-Languages: en
Canonical: https://www.raidhive.xyz/.well-known/security.txt
Policy: https://www.raidhive.xyz/privacy
Acknowledgments: https://www.raidhive.xyz/.well-known/security.txt

# RaidHive (www.raidhive.xyz) — report vulnerabilities responsibly.
# API: https://rb-d5yp.onrender.com — include steps to reproduce and impact.
# Do not test against production user accounts without permission.
`;

export default {
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/security.txt" || url.pathname === "/.well-known/security.txt") {
      return new Response(BODY, {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "public, max-age=86400",
        },
      });
    }
    return fetch(request);
  },
};
```

Repeat for `raidhive.xyz` or add one apex redirect to www.

---

## Option C — Cloudflare Snippet (response body)

If your plan supports **Snippets** on Transform Rules, you can return fixed text for path `/.well-known/security.txt` — same body as the file above.

---

## Maintenance

- Update **`Expires`** at least yearly (file uses `2027-12-13`).
- After email or policy URL changes, edit `static/.well-known/security.txt` and redeploy Worker or static file.

## Verify

```bash
curl -sSI https://www.raidhive.xyz/.well-known/security.txt | head -5
curl -sS https://www.raidhive.xyz/.well-known/security.txt
```