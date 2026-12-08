# issue-dupes

Does a free-tier embedding model find the original of a duplicate GitHub issue better than BM25 keyword search? This repo will measure it on duplicates that maintainers marked themselves (GitHub's `duplicateOf`), with the pass bar and the held-out split fixed before any data is collected.

**Status: Gate 0 in progress.** 5,816 labelled pairs collected from 8 repositories. The free Gemini tier embeds 1,000 texts a day, far fewer than the about 198,000 candidate issues, so the embedding method must be narrowed (likely to re-ranking BM25's top 20) before Gate 0 can pass. This is a portfolio project; demand has not been validated.

```
npm ci
npm test
GITHUB_TOKEN=... npm run collect    # writes data/pairs/ (git-ignored): ids and dates only
GEMINI_API_KEY=... npm run probe-limits -- --model gemini-embedding-001 --every 62   # synthetic text only
```

- [PRODUCT_RESEARCH.md](PRODUCT_RESEARCH.md): where labels come from, prior research, competitors, the free tier, data terms and risks
- [VALIDATION_PLAN.md](VALIDATION_PLAN.md): the gates, with the Gate 1 bar fixed in advance
- [docs/DATA.md](docs/DATA.md): how pairs are collected, every exclusion rule, and the first collection's counts
- [docs/GEMINI.md](docs/GEMINI.md): measured free-tier embedding limits and what they mean for the corpus
