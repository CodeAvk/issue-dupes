# Labelled pairs (Gate 0)

`npm run collect` builds (duplicate, original) pairs from public GitHub issues. The label is GitHub's `duplicateOf`: the original a maintainer named when closing an issue as a duplicate. No model is involved.

## How the pairs are read

- **Search.** GraphQL search for `repo:R is:issue reason:duplicate created:A..B` (`src/collect/search.ts`). `reason:duplicate` works but is not in GitHub's search docs, so each result's `stateReason` is checked too; none failed that check. Search returns at most 1,000 results per query, so larger date ranges are split in half until each part fits.
- **Fields.** For each issue: number, creation date, author, the account that closed it, and `duplicateOf` (number, creation date, repository). Nothing else, and no text.
- **Timeouts.** GitHub sometimes reports a server timeout as HTTP 200 with "Something went wrong". These are retried, then the page is asked again with fewer issues (50, 20, 5, 1).
- **One unreadable label.** For pytorch/pytorch #186516, GitHub fails every time `duplicateOf` is read, even alone. That issue is read without it and counted as `original_unreadable`.

## Exclusions

An issue is counted under the first rule it breaks (`src/collect/pairs.ts`), so the counts add up to the issues read:

| Rule | Why |
|---|---|
| `original_unreadable` | GitHub cannot return the original |
| `no_original` | closed as duplicate without naming the original |
| `other_repo` | the original is in another repository; a tool searches one repository |
| `original_not_older` | the original was opened after the duplicate; a tool only sees older issues |
| `bot_author` | opened by automation: GitHub's Bot type, a `[bot]` login, or gopherbot, fluttergithubbot or rustbot, which GitHub types as users |
| `bot_closer` | closed by automation, so no person made the call |
| `flood` | one author opened 5 or more duplicates within 24 hours; only the first of each burst is kept |
| `repeat_author_original` | the same author already has a pair with the same original |

The user-typed bots were found by listing the most frequent authors of duplicates in each repository. gopherbot alone opened 546 of golang/go's 1,255, mostly automated test-failure reports. The flood rule comes from pytorch/pytorch: one account opened about 40 near-identical issues within minutes on 2026-12-05, and a maintainer closed them against the same two or three originals.

## First collection (2026-12-07)

Every duplicate created before 2026-12-07 00:00 UTC. 289 GraphQL requests, 241 rate-limit points.

| Repository | Read | Pairs | No original | Original newer | Bots (author / closer) | Flood | Repeat | Other |
|---|---|---|---|---|---|---|---|---|
| microsoft/vscode | 4,629 | 2,000 | 1,374 | 614 | 54 / 474 | 24 | 30 | 59 other repo |
| flutter/flutter | 1,585 | 1,416 | 37 | 85 | 9 / 0 | 6 | 30 | 2 other repo |
| golang/go | 1,255 | 544 | 25 | 260 | 422 / 0 | 0 | 4 | |
| home-assistant/core | 807 | 603 | 54 | 79 | 0 / 0 | 0 | 9 | 62 other repo |
| rust-lang/rust | 633 | 508 | 17 | 78 | 8 / 0 | 6 | 6 | 10 other repo |
| python/cpython | 609 | 403 | 46 | 155 | 0 / 0 | 0 | 5 | |
| pytorch/pytorch | 501 | 137 | 15 | 206 | 0 / 22 | 105 | 15 | 1 unreadable |
| vercel/next.js | 314 | 205 | 18 | 77 | 0 / 5 | 0 | 9 | |
| **Total** | **10,333** | **5,816** | | | | | | |

**Split sizes** (cut-off 2026-09-01, fixed in `VALIDATION_PLAN.md`): 5,266 dev pairs and 550 held-out pairs. Held-out per repository: vscode 260, flutter 88, home-assistant 57, go 40, rust 40, cpython 40, pytorch 21, next.js 4. Only counts were looked at; nothing has been scored.

## What this shows

- **The size part of Gate 0 is met:** 5,816 pairs from 8 repositories, vscode the largest at 34% (cap 50%), and 550 held-out pairs (minimum 200).
- **vscode loses 1,374 issues for naming no original.** Why is **unverified**; one guess is older issues closed before maintainers named originals. Its pairs are recent: 1,879 of 2,000 were created in 2025 or 2026.
- **vscode's bot closes are a judgement call.** 474 duplicates were closed by automation, likely acting on a maintainer's command. They are excluded to keep every label a person's decision; this may drop good labels.
- **Held-out is uneven.** next.js has only 4 held-out pairs and pytorch 21, so per-repository results there will be too small to read on their own. The Gate 1 rule "gain in at least 3 repositories" will rest on vscode, flutter and home-assistant, with go, rust and cpython at 40 each.
- **Not yet met:** the candidate window and corpus size, and the Gemini embedding limits.

## What is stored

`data/` is git-ignored. `data/pairs/<owner>__<name>.json` holds repository, issue numbers and creation dates only; `data/pairs/summary.json` holds the counts above. No issue text or user names are stored.
