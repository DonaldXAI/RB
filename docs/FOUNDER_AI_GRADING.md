# Founder guide: AI grading & value for money

RaidHive pays creators from **your escrow** when each submission **passes automated grading** — not when you manually approve. This doc explains how grading works and how to design pools so you get **usable, on-brief work** for your USDC.

Full API reference: `LOVABLE_RENDER_API.md` (§ Launch, § Founder review vs payment, § Bounty submit).

---

## How grading works (one submission at a time)

1. Creator submits `deliverableText` + optional `deliverableUrl` (https).
2. Server checks gates: eligibility, creator rules, followers, active pool, funded category.
3. If the URL is a **public X post**, RaidHive fetches post text (and checks it matches the creator’s linked handle when used as proof).
4. **gpt-4o-mini** grades against:
   - **Originality & effort** — no copy-paste, spam, or ultra-low effort
   - **Your rubric** (`deliverableRequirements`) and **project brief** (`projectBrief`)
   - **Policy** — no engagement farming; **#ad / sponsored** disclosure when a public X post is required
5. **`approved: true`** → fixed **USDC per category** is reserved from your pool (badge / $RHIVE multipliers apply); **`approved: false`** → no pay (`ai_reason` explains why; resubmit may be allowed).

**Not a contest:** The AI does **not** pick “the best meme” or rank creators. **Multiple creators** can all pass until **remaining budget** is too low for another payout. There is **no stored score** on founder APIs — only `ai_reason` per row.

**What the AI does not do:** Download or watch arbitrary file/video URLs. It reads **text** (and X post text when applicable). Creators should describe work clearly in `deliverableText` and use X when you need public, verifiable posts.

---

## What founders control (your levers)

| Lever | API field | Why it matters |
|--------|-----------|----------------|
| **Rubric** | `deliverableRequirements` | **Primary quality control.** The model is instructed to match this literally. |
| **Context** | `projectBrief` | Facts, tone, token narrative — reduces off-brand passes. |
| **Categories & rates** | `bountyRates` / `baseRates` | Harder deliverables → higher category floors and your $/approval. |
| **Audience** | `minFollowers` | Filters reach before they submit. |
| **Public proof** | `requiresXPost` + disclosure | X URL + `#ad` when required; good for memes/threads you can repost. |
| **Pool size & duration** | `totalBudgetUsdc`, `durationHours` | Budget caps spend; time caps entries. |
| **Extensions** | `POST …/extend` (max **2**) | More time if budget remains — **no founder refund** of leftover USDC. |

---

## Write rubrics that get value for money

Use **`deliverableRequirements`** as a checklist the AI can enforce:

**Do**

- State **format** (e.g. “3 original memes, PNG or JPG links”, “thread ≥ 5 tweets”, “2–3 min video summary in text + YouTube link”).
- List **must-include** items (logo handle, key message, CTA, disclaimers).
- Define **reject** examples (“generic AI slop”, “reused templates”, “engagement bait”).
- Align rates with effort ($8 short video vs $5 meme pack, etc.).

**Avoid**

- Vague lines like “make viral content” or “be creative” with no criteria.
- Asking for likes, follows, reposts, or replies on a specific tweet (blocked at launch compliance).
- Expecting the AI to judge video quality without creators summarizing what they made in `deliverableText`.

---

## What you see after launch

- **`GET /api/campaigns/:campaignId/submissions`** — full text + links for **verified and rejected** submissions, plus `ai_reason`.
- **Verified** = already paid from escrow (pending vesting for creators).
- **Rejected** = not paid; you may still see the content — treat as confidential; flag abuse if needed.
- Use **`GET /api/founders/performance`** for spend, conversion (verified vs rejected), and extension counters.

---

## Positioning for your community (copy ideas)

- “Payouts are **automatic** when work **matches the brief** and passes RaidHive policy checks.”
- “**Many creators** can earn from one pool until the budget runs out — not winner-take-all.”
- “Read the **deliverable requirements** before submitting; that’s what we grade against.”

---

## Lovable — founder-facing UI (implement on launch + dashboard)

Add **in-product guidance** so founders don’t treat RaidHive like a manual approval marketplace.

### Launch bounty form (beside `projectBrief` / `deliverableRequirements`)

**Callout title:** *Get value for your USDC*

**Bullets (show as info panel or step tips):**

1. **Deliverable requirements = your grading rubric.** RaidHive AI approves or rejects each submission against this text. Be specific: format, length, must-haves, and what counts as off-brief.
2. **Project brief = context.** Use it for facts, tone, and what the project is — not for hidden rules; put enforceable criteria in deliverable requirements.
3. **Categories & rates.** You pay a **fixed USDC amount per approved submission** in that category (not “best entry wins”). Set rates that match the effort you want.
4. **Optional: Require X post** when you want public, shareable proof. Creators must use **#ad** / sponsorship disclosure on public posts when required.
5. **Pool budget & duration.** Only **verified** work spends escrow. If time runs out with budget left, you can **extend twice** (24/48/72h) — **refunds are not available** for leftover pool USDC.
6. **You don’t approve each file.** Approvals are **instant by AI** when criteria are met. Use the submissions dashboard to review outcomes and flag issues — not to gate payment.

**Field helpers:**

- `deliverableRequirements` placeholder: *Example: “Submit 2 original memes (your art), project handle in caption, no stock templates. Include image links or X post URL. Brief summary in submission text.”*
- `projectBrief` placeholder: *What the project is, audience, key messages — keep deliverable requirements as the checklist.*

**Validation (client-side):** Encourage min length on `deliverableRequirements` (e.g. ≥ 80 chars) with warning if short: *“Short rubrics lead to vague approvals — add concrete criteria.”*

### Founder submissions dashboard

- Banner: *“Verified = paid from your escrow. Rejected = not paid. Grading is automatic against your deliverable requirements.”*
- Show **`ai_reason`** prominently on each row.
- Link: *“How AI grading works”* → on-site section or help doc summarizing this file.

### Creator-facing bounty detail (same pool)

- Show founder’s **`deliverableRequirements`** and **`projectBrief`** prominently before submit.
- Note: *“Submissions are graded against the deliverable requirements below. Put your summary in the text field; use https links or X as required.”*

---

## Future improvements (not live today)

- Store/compare **scores** or founder sort-by-quality
- Variable payout by score band
- Founder manual approve before pay
- Vision / media analysis for linked assets