# Gemini embedding limits (Gate 0)

Google does not publish free-tier embedding limits; its docs point to AI Studio. They were measured on 2026-12-08 with `npm run probe-limits`, which sends batches of 100 made-up texts (250 words each, never issue text) until Google answers 429, and records the quota named in the answer.

## Results

| | gemini-embedding-001 | gemini-embedding-2 |
|---|---|---|
| Texts per call | 100 (101 is refused with HTTP 400) | 100 (same) |
| Per minute | **100 texts** | 100 texts (not probed alone; the per-day limit came first) |
| Per day | **1,000 texts** | **1,000 texts** |
| Quota id in the 429 | `EmbedContentRequestsPerMinutePerUserPerProjectPerModel-FreeTier` = 100; `EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier` = 1000 | `EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier` = 1000 |

- **Every text counts as one request,** even inside a batch call. One full batch uses a whole minute's quota.
- **The daily counts add up exactly.** For each model, 100 texts went to the batch-size test, and the paced probe (one batch every 62 seconds) was refused after 800 more (001, which had also used 100 in the first unpaced probe) or 900 more (embedding-2). Both reach 1,000.
- **The day resets at midnight Pacific.** The retry delays Google gave (5,928 s and 5,368 s) both end at 08:00 UTC.
- **The limits are per model and per Google project.** The key is shared with the owner's other projects, so they draw on the same 1,000 a day per model.
- Raw answers are in `data/limits/` (git-ignored).
- **A third limit, found on 2026-12-14 with real issue text:** `EmbedContentTokensPerMinutePerProjectPerModel-FreeTier` = **30,000 tokens a minute** (gemini-embedding-001). The synthetic probe never reached it: its 100 texts of 250 short words stayed under it. One batch of 20 real issues (72,954 characters) was refused on its own. `npm run embed` therefore caps each batch at 60,000 characters and paces batches by whichever limit they use more of, assuming at least 2 characters per token. On 2026-12-15 a 60,000-character batch was still refused, so some issue text (code, logs, non-English) takes more than one token per 2 characters. The budget is now 40,000 characters a minute, and a per-minute refusal is waited out (Google's retry delay plus 2 seconds, at most 3 times per batch) instead of ending the run; only the daily limit ends it. The next run, 433 texts, had no per-minute refusal.

## What this means for Gate 0

`VALIDATION_PLAN.md` asks that the candidate corpus fit the free quota "within about a week of requests": about 7,000 texts per model.

Issues created per repository, counted with GitHub search on 2026-12-07 (up to 2026-12-07):

| Repository | from 2024-06-01 | from 2024-12-01 | from 2025-06-01 |
|---|---|---|---|
| microsoft/vscode | 83,481 | 73,899 | 64,803 |
| home-assistant/core | 28,334 | 23,049 | 17,170 |
| flutter/flutter | 22,304 | 16,539 | 10,729 |
| pytorch/pytorch | 21,391 | 16,751 | 12,248 |
| golang/go | 13,234 | 10,698 | 8,258 |
| rust-lang/rust | 12,065 | 9,448 | 6,831 |
| python/cpython | 11,761 | 9,354 | 7,120 |
| vercel/next.js | 5,442 | 4,093 | 2,896 |
| **Total** | **198,012** | **163,831** | **130,055** |

The planned design embeds every issue of the 12 months before each query. With queries from 2025-06-01, that is about 198,000 texts: **about 200 days** of the free quota for one model. Even the smallest repository alone (next.js, 5,442) takes 6 days.

**So the quota part of Gate 0 is not met by the planned design.** The corpus cannot be embedded whole on the free tier. Options, for the owner to decide before anything is scored:

1. **Re-rank BM25's top candidates.** BM25 ranks the whole corpus (no quota), and embeddings re-rank its top 20 per query. Texts needed: queries plus their candidates, at most 21 per query, so about 300 queries fit in a week. The embedding method can then only find originals that BM25 already put in its top 20, so it measures "does re-ranking help", not "do embeddings retrieve better on their own".
2. **Sample queries and embed only what they need.** Same as 1 in cost; the corpus per query is too big to embed in full.
3. **Shrink to small repositories and short windows,** for example next.js, rust and cpython with a 3-month window. This is still thousands of texts per repository, and it fails the 5-repository rule.

Option 1 is the only one that keeps all 5+ repositories within about a week. It changes the method named in `VALIDATION_PLAN.md` (Gate 1, method 3), so it must be written there, with the date, before any held-out scoring.
