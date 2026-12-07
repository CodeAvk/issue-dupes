/**
 * Reads every issue of a repository closed as a duplicate within a creation-date range.
 *
 * GitHub search returns at most 1,000 results per query, so a range with more is split in
 * half until each part fits. `reason:duplicate` works in search but is not in GitHub's docs,
 * so `stateReason` is checked on every result as well.
 */
import { GitHubError, type GraphQL } from "../github/graphql.js";
import { ISSUE_FIELDS, ISSUE_FIELDS_NO_ORIGINAL, parseIssue, type IssueNode, type RawIssue } from "./pairs.js";

export const SEARCH_CAP = 1000;
const MIN_SPLIT_MS = 60_000;
/**
 * Page sizes to try in turn. Issues with very long timelines (pytorch/pytorch) make GitHub time
 * out on a full page, even after retries, so the same page is asked again with fewer issues.
 */
export const PAGE_SIZES = [50, 20, 5, 1];

const query = (fields: string) => `
query($q: String!, $after: String, $first: Int!) {
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on Issue { stateReason ${fields} } }
  }
  rateLimit { cost remaining resetAt }
}`;
const QUERY = query(ISSUE_FIELDS);
const QUERY_NO_ORIGINAL = query(ISSUE_FIELDS_NO_ORIGINAL);

interface SearchPage {
  search: {
    issueCount: number;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: (IssueNode & { stateReason?: string; unreadable?: boolean })[];
  };
}

export interface SearchResult {
  issues: RawIssue[];
  incomplete: string[]; // ranges that still held more than the cap at one minute
  notDuplicate: number; // results whose stateReason was not DUPLICATE
}

export function searchQuery(repo: string, from: Date, to: Date): string {
  const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
  return `repo:${repo} is:issue reason:duplicate created:${iso(from)}..${iso(to)}`;
}

export async function duplicatesBetween(gql: GraphQL, repo: string, from: Date, to: Date): Promise<SearchResult> {
  const out: SearchResult = { issues: [], incomplete: [], notDuplicate: 0 };
  await range(gql, repo, from, to, out);
  const unique = new Map(out.issues.map((i) => [i.number, i]));
  out.issues = [...unique.values()];
  return out;
}

async function range(gql: GraphQL, repo: string, from: Date, to: Date, out: SearchResult): Promise<void> {
  const q = searchQuery(repo, from, to);
  let page = await fetchPage(gql, q, null);
  const span = to.getTime() - from.getTime();
  if (page.search.issueCount > SEARCH_CAP) {
    if (span > MIN_SPLIT_MS) {
      const mid = new Date(from.getTime() + Math.floor(span / 2));
      await range(gql, repo, from, mid, out);
      await range(gql, repo, new Date(mid.getTime() + 1000), to, out);
      return;
    }
    out.incomplete.push(q);
  }
  for (;;) {
    for (const node of page.search.nodes) {
      if (!node || typeof node.number !== "number") continue;
      if (node.stateReason !== "DUPLICATE") {
        out.notDuplicate++;
        continue;
      }
      out.issues.push({ ...parseIssue(node), ...(node.unreadable ? { originalUnreadable: true } : {}) });
    }
    const info = page.search.pageInfo;
    if (!info.hasNextPage || !info.endCursor) break;
    page = await fetchPage(gql, q, info.endCursor);
  }
}

async function fetchPage(gql: GraphQL, q: string, after: string | null): Promise<SearchPage> {
  for (let i = 0; ; i++) {
    try {
      return await gql.query<SearchPage>(QUERY, { q, after, first: PAGE_SIZES[i] });
    } catch (e) {
      const timedOut = e instanceof GitHubError && /something went wrong|timeout/i.test(e.message);
      if (!timedOut) throw e;
      if (i + 1 < PAGE_SIZES.length) continue;
      // One issue still fails: read it without duplicateOf and mark its original unreadable.
      const page = await gql.query<SearchPage>(QUERY_NO_ORIGINAL, { q, after, first: 1 });
      page.search.nodes = page.search.nodes.map((n) => ({ ...n, duplicateOf: null, unreadable: true }));
      return page;
    }
  }
}
