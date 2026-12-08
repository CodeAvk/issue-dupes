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
3. Gemini embeddings (one model, chosen on dev);
4. optionally, BM25 or embeddings with a Gemini re-rank of the top 20, chosen on dev.

The best AI method on dev is frozen before held-out scoring, along with its model, dimensions, text preparation and prompt.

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
