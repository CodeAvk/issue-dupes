# PRODUCT_RESEARCH.md

Research for the next portfolio project, started 2026-12-07. No code yet. Facts carry their source; anything not checked is marked **unverified**. This is a portfolio project: **demand is not validated**.

## The idea

Given a new GitHub issue, rank the existing issues of the same repository that it most likely duplicates, so a maintainer can close it with a link instead of triaging it from scratch.

- **Baseline (no AI):** BM25 over issue title and body.
- **AI step:** Gemini embeddings (free tier), optionally with a Gemini re-rank of the top candidates.
- **Metric:** recall@5, meaning whether the original issue named by the maintainer is among the top 5. Also recall@1, recall@10 and MRR.

The AI has to beat BM25 by a margin fixed in advance (`VALIDATION_PLAN.md`), or it is dropped. ci-triage ended that way on 2026-12-03, so this plan fixes its bars before any data is collected.

## Where labels come from (measured 2026-12-07)

Maintainers can close an issue as a duplicate. GitHub's GraphQL API exposes this on each issue:
- `stateReason: DUPLICATE` marks the issue as closed as a duplicate.
- `duplicateOf` gives "the original issue that this issue has been marked as a duplicate of" (docs.github.com/en/graphql/reference/issues).
- The REST timeline event `marked_as_duplicate` does not carry the original issue, so the collector uses GraphQL.

**Volume.** These are issues closed as duplicate, counted with the search query `reason:duplicate`, all time vs closed since 2025-06-01:

| Repository | All | Since 2025-06 |
|---|---|---|
| microsoft/vscode | 4,628 | 4,471 |
| flutter/flutter | 1,583 | 1,131 |
| golang/go | 1,255 | 963 |
| home-assistant/core | 807 | 649 |
| rust-lang/rust | 633 | 442 |
| python/cpython | 612 | 496 |
| pytorch/pytorch | 501 | 467 |
| vercel/next.js | 314 | 292 |
| nodejs/node, microsoft/terminal, denoland/deno, electron/electron, microsoft/TypeScript, kubernetes/kubernetes | 16 to 92 each | |

Close-as-duplicate arrived in GitHub's interface on 2024-12-12, which explains why nearly all are recent. The `reason:duplicate` search qualifier works, but GitHub's search docs list only `completed` and `"not planned"`, so it could change.

**Label quality.** The 50 newest duplicates per repository were sampled:

| Repository | `duplicateOf` set | Original in the same repo | Original older than the duplicate |
|---|---|---|---|
| microsoft/vscode | 32 | 32 | 31 |
| golang/go | 48 | 48 | 42 |
| flutter/flutter | 49 | 49 | 47 |
| python/cpython | 50 | 50 | 42 |
| rust-lang/rust | 49 | 48 | 48 |
| home-assistant/core | 42 | 38 | 40 |
| pytorch/pytorch | 50 | 50 | 50 |
| vercel/next.js | 48 | 48 | 40 |

- Most duplicates name their original, so the labels are a maintainer's explicit decision, not an inference. This avoids ci-triage's problem, where re-run labels were noisy.
- Some originals are newer than the duplicate, when maintainers keep the better-written report. A tool sees only older issues, so only pairs whose original is older count.
- pytorch closed its 50 newest duplicates within two days (2026-12-04 to 12-05). That looks like automated bulk closing, so bot-authored and bulk-closed issues must be found and excluded, and the exclusions counted.
- An older approach would find "Duplicate of #N" in comments. A regex finds a reference in only 4–48% of sampled issues, and `duplicateOf` makes it unnecessary.

## Prior research

- **Zhang et al., "Duplicate Bug Report Detection: How Far Are We?"** (TOSEM 32(4), 2023, arXiv 2212.00548). "A simpler technique outperforms recently proposed sophisticated techniques on most projects": REP (BM25F plus 7 features) beat deep-learning models by 22.3% on average in recall@10. On Eclipse, REP's recall@10 was 0.721. Their benchmark includes VS Code.
- **CUPID** (arXiv 2308.10022). REP with ChatGPT gives recall@10 of 0.602–0.654, 5–8% above the best previous method.
- **Embedding comparison** (arXiv 2308.09193, Bugzilla projects). Recall@5 is about 9–36% for embedding models and 13–18% for TF-IDF; BM25 was not tested.
- **Lazar et al. 2014 BugRepo** (Bugzilla; Zenodo, CC BY 4.0). An older dataset, not GitHub.
- No peer-reviewed comparison of Gemini embeddings against BM25 on GitHub issues was found (**unverified gap**).

**What this means:** the literature's warning is that simple lexical methods are hard to beat. Plain BM25 is weaker than REP, so beating it is a lower bar than the papers set. The write-up must say so and must not claim to beat the state of the art.

## Competitors and alternatives (checked 2026-12-07)

- **GitHub itself.** Since a public preview on 2026-06-18, issue creation "flags potential matches against existing issues", up to 3 suggestions (GitHub changelog). Its method and accuracy are not published, and who has access is **unverified**. Copilot also "checks for similar existing issues" before creating one from Slack or Teams (2026-09-25 changelog; scope **unverified**).
- **Go's Gaby (Oscar).** It replies to new golang/go issues with up to ten related links, using Gemini (go.googlesource.com/oscar). In the samples above it posts as `gabyhelp`.
- **GitHub Actions and bots:**
  - wow-actions/potential-duplicates (string distance, MIT)
  - pelikhan/action-genai-issue-dedup (LLM via GitHub Models, MIT)
  - probot-issue-duplicate-detection (ISC)
  - simili-bot (semantic search; licence **unverified**)
  - Repo Assistant AI (OpenAI embeddings)
  - Elastic's Duplicate Issue Detector workflow (seen only in a search snippet)
- **No tool found publishes an accuracy number.**

**Angle:** the space is crowded, so this cannot be "a duplicate bot". The project is a **measured comparison** on maintainer-labelled pairs: plain BM25 vs Gemini embeddings vs embeddings plus re-rank, on held-out data, with the bars fixed in advance. Any GitHub Action comes afterwards and only if the AI wins.

## Is AI needed? (rule: AI must beat a simpler baseline)

1. **BM25** over title and body, tuned only on the dev split.
2. **Most recent issues:** rank candidates by recency. This trivial baseline shows how much is just "the original was filed last week".

The AI step is kept only if it clears the Gate 1 bar on held-out data. Duplicates often describe the same fault in different words ("crash on save" vs "app closes when writing a file"), so embeddings could plausibly win. The literature above says the gain may be small.

## Gemini free tier (checked 2026-12-07)

- **Models.**
  - `gemini-embedding-001` is text only, takes 2,048 input tokens, and has task types such as RETRIEVAL_QUERY and RETRIEVAL_DOCUMENT.
  - `gemini-embedding-2` is multimodal, takes 8,192 tokens, and takes no task type (the task goes in the prompt).
  - Both give 3072 dimensions by default and can be cut down to 128.
  - The two models' vector spaces are incompatible (aistudio.google.com/docs/embeddings).
- **Pricing and data use.** Both are "Free of charge" on the free tier. Free-tier content is "used to improve our products: Yes" (aistudio.google.com/docs/pricing). So only public issue text from public repositories is sent, never private data.
- **Rate limits** for embeddings are not published; the docs point to AI Studio. Measured on 2026-12-08 (`docs/GEMINI.md`): 100 texts per minute and 1,000 per day per model, each text counted as one request.
- **Key check (2026-12-07).** One call to each model with the existing free-tier key returned a 768-dimension vector.
- **Feasibility question.** Every candidate issue must be embedded, not just the queries. A year of vscode issues is tens of thousands of texts. Corpus size against the free quota decides which repositories and time windows are possible. Gate 0 measures it.

## Data terms (from ci-triage's check on 2026-12-05)

- GitHub's Acceptable Use Policies (§7) allow research use of public, non-personal information, with open-access results.
- Other users get no licence to republish content off GitHub (Terms D.5).
- Issue text can contain usernames and personal details. So the repo commits ids and labels only (repository, issue numbers, original's number), never issue text, and keeps any downloaded text local and git-ignored.

## Risks

- **AI may not clear the bar.** The prior research above says simple lexical methods are hard to beat, the same outcome as ci-triage.
- **Crowded space.** GitHub now does this natively, so the value is the measurement, not the tool.
- **Memorisation.** Models may have seen these public issues in training. Held-out pairs will come from issues created after the collection starts or after the model's release, whichever the plan fixes.
- **Leakage through the text.** A duplicate's body may be edited to mention the original's number. Issue references and links are stripped from query text for every method alike.
- **Quota.** Confirmed 2026-12-08: the full corpus does not fit the free quota (1,000 texts a day), so embeddings can only re-rank a short list.
- **No users.** Demand is not validated.

## Decision

**Go to Gate 0.** The data exists in volume, with explicit labels and a clear baseline. Gate 0 must show that a corpus fits the free embedding quota before any modelling starts.

## Open research tasks

- [x] Measure embedding rate limits. Done 2026-12-08: 100 per call, 100 per minute, 1,000 per day per model.
- [x] Decide the candidate window. Corpus measured 2026-12-08: about 198,000 issues for queries from 2025-06-01, far beyond the free quota. Owner decided on 2026-12-09: embeddings re-rank BM25's top 20, on sampled queries (`VALIDATION_PLAN.md`).
- [x] Find bot-authored and bulk-closed duplicates (pytorch) and define the exclusion rule. Done 2026-12-07: pytorch's "bulk" was one account flooding near-identical issues, not a bot; the flood and bot rules are in `docs/DATA.md`.
- [ ] Check whether GitHub's own duplicate suggestions can be observed in the API, to compare against (**unverified**).
