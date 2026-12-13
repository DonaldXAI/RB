# Render backend deploy (RaidHive API)

**Service:** auto-deploy from GitHub `main` → `https://rb-d5yp.onrender.com`  
**Repo:** `DonaldXAI/RB` (this `raidhive-backend` folder is the Render root)

Always use **add → commit → push**; Render deploys when `main` updates (no separate deploy CLI).

---

## Full deploy (after local changes)

```bash
cd /Users/donaldomondi/RaidHive/RBack/raidhive-backend

npm run build

git add -A
git status

git commit -m "$(cat <<'EOF'
Short summary of why (1–2 sentences).
EOF
)"

git push origin main
```

Wait 1–3 minutes, then smoke:

```bash
BASE=https://rb-d5yp.onrender.com

curl -sS "$BASE/health" || curl -sS -o /dev/null -w "health: %{http_code}\n" "$BASE/api/bounties/categories"
curl -sS "$BASE/api/early-adopters/config" | jq .
curl -sS -o /dev/null -w "ea beta-balance: %{http_code}\n" "$BASE/api/early-adopters/founder/beta-balance"
```

`ea beta-balance: 401` = route exists (good). `404` = deploy not finished or wrong commit.

---

## Push only (already committed)

```bash
cd /Users/donaldomondi/RaidHive/RBack/raidhive-backend
git push origin main
```

---

## Render dashboard (env / redeploy)

1. [dashboard.render.com](https://dashboard.render.com) → **RB** web service  
2. **Environment** — edit vars → **Save** (redeploys)  
3. **Events** — confirm deploy from latest commit  
4. **Logs** — if build fails  

Early Adopters env: see `docs/EARLY_ADOPTERS_LAUNCH.md` Part 2.

---

## Do not

- `git push --force` to `main`
- Commit `.env` (secrets)