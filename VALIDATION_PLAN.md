# VALIDATION_PLAN.md

Rule: nothing is built past a gate until it passes. Results are logged below, including failures. Learned from ci-triage: the bars, the held-out split and the pass test are all fixed here **before any data is collected**, and the held-out split is scored once.

## Gate 0: data, access, quota
Pass when all hold:
- A collector gathers (duplicate, original) pairs from GitHub's `duplicateOf` for at least 5 public repositories. It keeps only same-repository pairs whose original is older than the duplicate, and excludes bot-authored and bulk-closed issues. Every exclusion is counted.
- At least 600 pairs in total, from at least 5 repositories, with no repository above 50%.
- For each repository, the candidate set is defined: every issue created in the 12 months before the query, with the original inside that window. Pairs whose original falls outside it are counted and dropped. The corpus is measured and fits the free embedding quota within about a week of requests.
- Gemini embedding limits are measured and recorded.
- Only ids and labels are committed; issue text stays local.

## Gate 1: does AI beat the baselines? (fixed 2026-12-07, before any data)
**Split, by time.** Pairs whose duplicate was created before 2026-09-01 are dev, for tuning. Pairs created from 2026-09-01 onward are held-out, used once, and need at least 200 pairs. If the held-out count is too small, the cut-off moves earlier **before** any held-out scoring, and the change is logged. Queries and candidates have issue references and links stripped, for every method alike.

**Methods,** each ranking the candidates of one query:
1. most recent first;
2. BM25 (title and body), its parameters tuned on dev only;
3. ~~Gemini embeddings over all candidates~~ **replaced 2026-12-09, see below;**
4. ~~optionally, a Gemini re-rank of the top 20~~ **dropped 2026-12-09:** text generation on the same free key allowed about 20 requests a day in the owner's earlier projects, too few for hundreds of queries.

The best AI method on dev is frozen before held-out scoring, along with its model, dimensions, text preparation and prompt.

### Change of 2026-12-09, before any scoring (owner decision)
The free tier embeds 1,000 texts a day per model, and the full candidate corpus is about 198,000 issues (`docs/GEMINI.md`), so method 3 is replaced by:

**3. BM25 top 20, re-ranked by Gemini embeddings.** BM25 (method 2, as tuned on dev) ranks every candidate; the query and BM25's top 20 are embedded, and those 20 are re-ordered. Positions 21 and below keep BM25's order. On dev, one of these is chosen and then frozen: the model (gemini-embedding-001 or gemini-embedding-2), and the score (cosine similarity alone, or `w * cosine + (1 - w) * normalised BM25` with w in 0.25, 0.5, 0.75).

**Depth changed from 20 to 50 on 2026-12-15 (owner decision), before any embedding was scored.** On dev, BM25's R@20 (62.7%) was below the pass bar (R@5 53.0% + 10 = 63.0%), so a top-20 re-rank could not pass even if perfect (`docs/BASELINES.md`). BM25's R@50 on dev is 69.9%. Wherever "top 20" appears in this section, read "top 50"; the bar is unchanged. Cost: up to 51 texts per query, so about 4,200 dev texts and 10,800 held-out texts per model, at most 900 a day.

Consequences, accepted in advance:
- The AI can only find originals that BM25 already put in its top 20, so BM25's recall@20 is the ceiling; it is reported next to every result. The question becomes "does embedding re-ranking help BM25", not "do embeddings retrieve better on their own".
- **Queries are sampled,** since every query costs up to 21 texts. Seeded random sample per repository (`npm run sample-queries`, seed 20261209), frozen as id lists in `eval/` and never redrawn:
  - dev: duplicates created 2025-06-01 to before 2026-09-01, up to 15 per repository;
  - held-out: duplicates created from 2026-09-01 (to the collection cut-off of 2026-12-07), up to 50 per repository. This must give at least 200 queries.
- **Text preparation, for every method alike:** title, a blank line, then the body, with issue references (`#123`, `owner/repo#123`) and links removed. Embeddings take the first 4,000 characters.
- **Candidates:** the repository's issues created in the 12 months before the query, excluding the query itself. The pass bar above is unchanged.

**Metrics:** recall@5 (primary), recall@1, recall@10 and MRR, overall and per repository.

**Pass** when, on held-out and against BM25:
- recall@5 is at least 10 points higher;
- the lower end of the 95% bootstrap interval of the recall@5 difference is above 0 (resampling whole queries, paired);
- the gain shows in at least 3 of the 5 or more repositories.

**If it does not pass:** the AI step is dropped and recorded in `PRODUCT_RESEARCH.md`. There is no second held-out test unless the owner decides one in advance, with new data and its rules written here first.

## Gate 2: user validation
**Waived by the owner, as for the earlier portfolio projects.** Demand is **not validated**, and nothing may claim demand, users or validation.

## Gate 3: narrow MVP
Only after Gate 1 passes: a CLI (and possibly a GitHub Action) that, for a new issue, lists likely originals with a similarity score, plus the evaluation that keeps it honest in CI. Success criteria are fixed in `PLAN.md` before building.

## Log
| Date | Gate | Result |
|---|---|---|
| 2026-12-07 | Research | Started. `duplicateOf` names the original for 64–100% of recent duplicates in 8 sampled repositories; volume is hundreds to thousands per repository since 2025. GitHub now previews native duplicate suggestions, and no tool found publishes accuracy. Prior research warns simple lexical methods are hard to beat. Both Gemini embedding models answer on the free key; limits are unpublished. Decision: go to Gate 0. See `PRODUCT_RESEARCH.md`. |
| 2026-12-07 | 0 | Collector built and run. 10,333 duplicates read from 8 repositories; 5,816 pairs kept after counted exclusions (no original, original in another repository or newer, bots including three user-typed bot accounts, author floods of 5+ in 24 hours, repeats). Largest repository vscode at 34%. 5,266 dev and 550 held-out pairs; held-out not scored. Size part met; candidate corpus and embedding limits still open. See `docs/DATA.md`. |
| 2026-12-08 | 0 | Embedding limits measured (`docs/GEMINI.md`): 100 texts per call, 100 per minute and **1,000 per day** per model, every text counted as one request. The planned corpus (every issue in the 12 months before each query) is about 198,000 texts for queries from 2025-06-01, about 200 days of quota. **Quota part not met by the planned design.** Method 3 must change before any scoring; the options are listed in `docs/GEMINI.md`, for the owner to decide. |
| 2026-12-09 | 0 | Owner chose re-ranking: method 3 is now BM25's top 20 re-ranked by Gemini embeddings; method 4 dropped. Query samples drawn and frozen in `eval/` (see the change note under Gate 1). Recorded before any scoring. |
| 2026-12-10 | 1 (dev only) | Baselines on dev (`docs/BASELINES.md`): 37 of 120 dev queries dropped because their original is over 12 months older (31%); 83 scored. Recency R@5 13.3%; BM25 R@5 53.0% with k1 2, b 0.9 chosen on dev (grid spread 48.2–53.0%, noise-sized), frozen for held-out. BM25 R@20 is 62.7%, the most a top-20 re-rank can reach, and it is below the 63.0% bar. Held-out checked by dates only: 212 of 295 sampled queries are usable (minimum 200). Bar unchanged; owner to decide between running as planned and re-ranking deeper, before any embedding is scored. |
| 2026-12-14 | 1 (dev only) | Re-ranker and embedding runner built (`src/rank/rerank.ts`, `npm run embed`): BM25 top `depth` re-ordered by cosine or a cosine/BM25 blend, embeddings cached on disk at 768 dimensions, daily cap of 900 texts, dev only. A further free-tier limit was found: 30,000 tokens a minute per model (`docs/GEMINI.md`). 100 dev texts embedded so far; nothing scored. The depth (20 as planned, or deeper) is still the owner's decision. |
| 2026-12-15 | 1 (dev only) | Owner chose to re-rank BM25's top 50 instead of the top 20, before any embedding was scored. Dev ceiling (BM25 R@50) 69.9% against the 63.0% bar. Bar unchanged. |
| 2026-12-17 | 1 (dev only) | Embedding runner fixed: per-minute token limit budgeted at 40,000 characters a minute, per-minute refusals waited out. Dev embedding at depth 50 in progress: about 870 to 900 of about 4,200 texts per model so far. Nothing scored. |
