# issue-dupes

Does a free-tier embedding model find the original of a duplicate GitHub issue better than BM25 keyword search? This repo will measure it on duplicates that maintainers marked themselves (GitHub's `duplicateOf`), with the pass bar and the held-out split fixed before any data is collected.

**Status: Gate 0 in progress.** 5,816 labelled pairs collected from 8 repositories; the candidate corpus and the Gemini embedding limits are still to measure. This is a portfolio project; demand has not been validated.

```
npm ci
npm test
GITHUB_TOKEN=... npm run collect    # writes data/pairs/ (git-ignored): ids and dates only
```

- [PRODUCT_RESEARCH.md](PRODUCT_RESEARCH.md): where labels come from, prior research, competitors, the free tier, data terms and risks
- [VALIDATION_PLAN.md](VALIDATION_PLAN.md): the gates, with the Gate 1 bar fixed in advance
- [docs/DATA.md](docs/DATA.md): how pairs are collected, every exclusion rule, and the first collection's counts
