# Baselines on dev (2026-12-10)

`npm run fetch-text -- --split dev` downloads the issues the dev queries need; `npm run evaluate -- --split dev` scores the non-AI baselines. Held-out is not touched: its text is not downloaded and the command refuses it. Results, with issue ids and ranks only, are in `eval/dev-baselines.json`.

## Setup

- **Queries:** the 120 frozen dev queries (`eval/dev-queries.txt`), 15 per repository.
- **Candidates:** the repository's issues created in the 365 days before the query, pull requests excluded. Median candidates per query: 2,150 (next.js) to 44,291 (vscode).
- **Text:** title, a blank line, the body (stored up to 20,000 characters), with issue references (`#123`, `owner/repo#123`, `GH-123`) and links removed.
- **BM25:** lowercased letter-and-digit tokens of 2+ characters, a short English stop list. Word statistics come only from the query's candidates, so nothing filed after the query is used. Ties go to the newer issue.
- **Downloaded:** 164,510 issues in 1,993 GraphQL requests (vscode 69,708, home-assistant 23,923, flutter 19,739, pytorch 17,919, rust 10,252, go 9,844, cpython 8,854, next.js 4,271). The text stays in git-ignored `data/text/`.

## Skipped queries

**37 of the 120 dev queries (31%) are skipped because the original is more than 365 days older than the duplicate.** The plan fixed a 12-month window and says such pairs are counted and dropped. Every other original was found in the downloaded text, so 83 queries are scored.

The held-out sample was checked the same way, by dates only, without scoring: 212 of its 295 queries have their original within 12 months. That clears the minimum of 200, narrowly. By repository: home-assistant 48 of 50, vscode 43 of 50, flutter 29 of 50, cpython 25 of 40, rust 24 of 40, go 22 of 40, pytorch 17 of 21, next.js 4 of 4.

## Results (83 dev queries)

Recall@k is the share of queries whose original is in the top k.

| Method | R@1 | R@5 | R@10 | R@20 | MRR |
|---|---|---|---|---|---|
| Most recent first | 6.0% | 13.3% | 19.3% | 21.7% | 0.103 |
| BM25, k1 1.2, b 0.75 (default) | 30.1% | 50.6% | 56.6% | 59.0% | 0.404 |
| **BM25, k1 2, b 0.9 (chosen on dev)** | 28.9% | **53.0%** | 57.8% | **62.7%** | 0.401 |

Per repository (BM25 chosen, R@5; n = scored queries): rust 62.5% (8), pytorch 77.8% (9), home-assistant 71.4% (14), cpython 60.0% (10), go 50.0% (6), next.js 40.0% (10), vscode 38.5% (13), flutter 30.8% (13).

- **BM25 is far ahead of recency,** so most duplicates are not just "the issue filed last week".
- **Tuning barely matters.** Across the 12 grid points (k1 0.9 to 2, b 0.5 to 0.9), R@5 runs from 48.2% to 53.0%: 40 to 44 queries out of 83, a 4-query spread. The chosen point is a corner of the grid. It is frozen as the BM25 baseline for held-out, as the plan requires, but its edge over the default is noise-sized.
- **Per-repository numbers rest on 6 to 14 queries** each and are only indicative.

## What this means for Gate 1

The AI step re-ranks BM25's top 20 (decided 2026-12-09). It cannot move an original that BM25 left outside the top 20, so its best possible R@5 is BM25's R@20.

On dev, that ceiling is **62.7%**, while the pass bar is BM25's R@5 plus 10 points, **63.0%**. **Even a perfect re-ranker would fall just short of the bar on dev.** Held-out will differ, but the bar is at or above what the re-rank design can reach.

This is recorded before any embedding is computed. Changing the bar now would be moving the goalposts after seeing data, so the bar stays as it is. The owner decides whether to:
- keep the design and run Gate 1 as planned, expecting a likely fail; or
- re-rank deeper (for example the top 50) before any embedding is scored. That costs up to 51 texts per query, about 11,000 for the 212 held-out queries: 11 days of one model's free quota.

**Decision (2026-12-15):** the owner chose to re-rank deeper, the top 50. BM25's R@50 on dev is 69.9% (R@30 63.9%, R@100 75.9%), so the ceiling is now above the bar. To pass, the re-ranker must still place about nine in ten of the originals BM25 finds in its top 50 into the top 5.
