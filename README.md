# issue-dupes

Does a free-tier embedding model find the original of a duplicate GitHub issue better than BM25 keyword search? This repo will measure it on duplicates that maintainers marked themselves (GitHub's `duplicateOf`), with the pass bar and the held-out split fixed before any data is collected.

**Status: Gate 0 in progress.** 5,816 labelled pairs collected from 8 repositories. The free Gemini tier embeds 1,000 texts a day, far fewer than the about 198,000 candidate issues, so the AI step is narrowed to **re-ranking BM25's top 50** (decided 2026-12-09 for the top 20, deepened to 50 on 2026-12-15, before any scoring). 120 dev and 295 held-out queries are sampled and frozen in `eval/`. On dev, BM25 finds the original in its top 5 for 53.0% of queries and in its top 20 for 62.7%. That top-20 figure capped a top-20 re-ranker below the pass bar of 63.0%, so the re-rank depth was raised to 50, where BM25 reaches 69.9% (`docs/BASELINES.md`). This is a portfolio project; demand has not been validated.

```
npm ci
npm test
GITHUB_TOKEN=... npm run collect    # writes data/pairs/ (git-ignored): ids and dates only
GEMINI_API_KEY=... npm run probe-limits -- --model gemini-embedding-001 --every 62   # synthetic text only
npm run sample-queries              # drew eval/*-queries.txt once; refuses to redraw
GITHUB_TOKEN=... npm run fetch-text -- --split dev   # issue text for dev queries, into data/text/
npm run evaluate -- --split dev     # recency and BM25 baselines; held-out is refused
GEMINI_API_KEY=... npm run embed -- --model gemini-embedding-001   # dev only; resumable, stops at the daily cap
```

- [PRODUCT_RESEARCH.md](PRODUCT_RESEARCH.md): where labels come from, prior research, competitors, the free tier, data terms and risks
- [VALIDATION_PLAN.md](VALIDATION_PLAN.md): the gates, with the Gate 1 bar fixed in advance
- [docs/DATA.md](docs/DATA.md): how pairs are collected, every exclusion rule, and the first collection's counts
- [docs/GEMINI.md](docs/GEMINI.md): measured free-tier embedding limits and what they mean for the corpus
- [docs/BASELINES.md](docs/BASELINES.md): recency and BM25 on the dev queries, and the re-rank ceiling
