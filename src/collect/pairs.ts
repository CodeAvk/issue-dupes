/**
 * Turns issues that maintainers closed as duplicates into (duplicate, original) pairs.
 *
 * The label is GitHub's `duplicateOf`: the issue a maintainer named as the original.
 * Exclusions are applied in the order of `REASONS`; an issue is counted under the first rule
 * it breaks, so the counts add up to the number of issues read.
 */

export interface Actor {
  login: string;
  bot: boolean;
}

/** One issue closed as a duplicate, as read from GitHub. */
export interface RawIssue {
  number: number;
  createdAt: string;
  author: Actor | null; // null when the account was deleted
  closer: Actor | null; // who closed it; null if the event is missing
  original: { number: number; createdAt: string; repo: string } | null;
  originalUnreadable?: boolean; // GitHub fails when reading duplicateOf (seen once, pytorch #186516)
}

/** A labelled pair. Ids and dates only: no text and no user names. */
export interface Pair {
  repo: string;
  duplicate: number;
  original: number;
  duplicateCreatedAt: string;
  originalCreatedAt: string;
}

export const REASONS = [
  "original_unreadable", // GitHub errors when asked for duplicateOf
  "no_original", // duplicateOf is not set
  "other_repo", // the original is in another repository
  "original_not_older", // the original was opened after the duplicate
  "bot_author", // opened by a bot
  "bot_closer", // closed by a bot or automation
  "flood", // part of one author's burst of duplicates, after the first
  "repeat_author_original", // same author and same original as an earlier pair
] as const;
export type Reason = (typeof REASONS)[number];

export interface FloodRule {
  minIssues: number; // this many duplicates from one author...
  hours: number; // ...opened within this many hours form a burst
}

/** Fixed 2026-12-07 from pytorch/pytorch, where one account opened about 40 duplicates in minutes. */
export const DEFAULT_FLOOD: FloodRule = { minIssues: 5, hours: 24 };

export interface PairResult {
  pairs: Pair[];
  read: number;
  excluded: Record<Reason, number>;
  floodAuthors: number; // how many authors had a burst (names are not kept)
}

/**
 * Automation accounts that GitHub types as ordinary users. Found on 2026-12-07 by listing the
 * most frequent authors of duplicates in each repository: gopherbot alone opened 546 of
 * golang/go's 1,255 (automated test-failure and crash reports).
 */
export const USER_TYPED_BOTS = new Set(["gopherbot", "fluttergithubbot", "rustbot"]);

function isBot(login: string, typename: string | undefined): boolean {
  return typename === "Bot" || login.endsWith("[bot]") || USER_TYPED_BOTS.has(login.toLowerCase());
}

interface ActorNode {
  login: string;
  __typename?: string;
}

/** The GraphQL fields `ISSUE_FIELDS` asks for, as returned. */
export interface IssueNode {
  number: number;
  createdAt: string;
  author: ActorNode | null;
  duplicateOf: { number: number; createdAt: string; repository: { nameWithOwner: string } } | null;
  timelineItems?: { nodes: ({ actor?: ActorNode | null } | null)[] };
}

const BASE_FIELDS = `
  number
  createdAt
  author { login __typename }
  timelineItems(itemTypes: [CLOSED_EVENT], last: 1) { nodes { ... on ClosedEvent { actor { login __typename } } } }
`;
/** Every field the collector reads; without `duplicateOf` when GitHub cannot return it. */
export const ISSUE_FIELDS = `${BASE_FIELDS} duplicateOf { number createdAt repository { nameWithOwner } }`;
export const ISSUE_FIELDS_NO_ORIGINAL = BASE_FIELDS;

export function parseIssue(node: Omit<IssueNode, "duplicateOf"> & Partial<Pick<IssueNode, "duplicateOf">>): RawIssue {
  const actor = (a: ActorNode | null | undefined): Actor | null =>
    a ? { login: a.login, bot: isBot(a.login, a.__typename) } : null;
  const closeNode = node.timelineItems?.nodes.at(-1);
  return {
    number: node.number,
    createdAt: node.createdAt,
    author: actor(node.author),
    closer: actor(closeNode?.actor),
    original: node.duplicateOf
      ? {
          number: node.duplicateOf.number,
          createdAt: node.duplicateOf.createdAt,
          repo: node.duplicateOf.repository.nameWithOwner,
        }
      : null,
  };
}

/**
 * Issue numbers that sit in an author's burst, except the first issue of each burst.
 * A burst is `minIssues` or more duplicates from one author opened within `hours`.
 */
export function floodMembers(issues: RawIssue[], rule: FloodRule): { drop: Set<number>; authors: number } {
  const byAuthor = new Map<string, RawIssue[]>();
  for (const i of issues) {
    if (!i.author) continue;
    const list = byAuthor.get(i.author.login) ?? [];
    list.push(i);
    byAuthor.set(i.author.login, list);
  }
  const drop = new Set<number>();
  let authors = 0;
  const span = rule.hours * 3600_000;
  for (const list of byAuthor.values()) {
    if (list.length < rule.minIssues) continue;
    list.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.number - b.number);
    const t = list.map((i) => Date.parse(i.createdAt));
    const inBurst = new Array<boolean>(list.length).fill(false);
    let end = 0;
    for (let start = 0; start < list.length; start++) {
      end = Math.max(end, start);
      while (end + 1 < list.length && t[end + 1]! - t[start]! <= span) end++;
      if (end - start + 1 >= rule.minIssues) inBurst.fill(true, start, end + 1);
    }
    if (!inBurst.includes(true)) continue;
    authors++;
    for (let k = 0; k < list.length; k++) {
      // keep the first issue of each burst; a gap longer than the window starts a new burst
      if (inBurst[k] && k > 0 && inBurst[k - 1] && t[k]! - t[k - 1]! <= span) drop.add(list[k]!.number);
    }
  }
  return { drop, authors };
}

export function toPairs(repo: string, issues: RawIssue[], rule: FloodRule = DEFAULT_FLOOD): PairResult {
  const excluded = Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<Reason, number>;
  const unique = [...new Map(issues.map((i) => [i.number, i])).values()].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.number - b.number,
  );
  const flood = floodMembers(unique, rule);
  const seen = new Set<string>();
  const pairs: Pair[] = [];
  for (const i of unique) {
    let reason: Reason | null = null;
    if (i.originalUnreadable) reason = "original_unreadable";
    else if (!i.original) reason = "no_original";
    else if (i.original.repo.toLowerCase() !== repo.toLowerCase()) reason = "other_repo";
    else if (Date.parse(i.original.createdAt) >= Date.parse(i.createdAt)) reason = "original_not_older";
    else if (i.author?.bot) reason = "bot_author";
    else if (i.closer?.bot) reason = "bot_closer";
    else if (flood.drop.has(i.number)) reason = "flood";
    else if (i.author) {
      const key = `${i.author.login}#${i.original.number}`;
      if (seen.has(key)) reason = "repeat_author_original";
      seen.add(key);
    }
    if (reason) {
      excluded[reason]++;
      continue;
    }
    pairs.push({
      repo,
      duplicate: i.number,
      original: i.original!.number,
      duplicateCreatedAt: i.createdAt,
      originalCreatedAt: i.original!.createdAt,
    });
  }
  return { pairs, read: unique.length, excluded, floodAuthors: flood.authors };
}
