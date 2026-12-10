/**
 * npm run fetch-text -- --split dev [--repos owner/a,owner/b] [--max-requests 4000]
 *
 * Downloads the title and body of every issue a split's queries need: for each repository, all
 * issues created from 12 months before its earliest query up to its latest query. Pull requests
 * are not included. The text stays local in data/text/<owner>__<name>.jsonl (git-ignored); it is
 * public issue text and is never committed.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitHubError, GraphQL, loadToken } from "../github/graphql.js";
import { DEV_FILE, HELDOUT_FILE, readList } from "../eval/sample.js";
import type { Pair } from "./pairs.js";

export const SEARCH_CAP = 1000;
const MIN_SPLIT_MS = 60_000;
export const PAGE_SIZES = [100, 50, 20, 5, 1];
/** Bodies are cut here when stored; embeddings later use only the first 4,000 characters. */
export const MAX_BODY = 20_000;
export const WINDOW_DAYS = 365;

/** One stored issue. */
export interface IssueText {
  n: number;
  t: string; // createdAt
  title: string;
  body: string;
}

const QUERY = `
query($q: String!, $after: String, $first: Int!) {
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on Issue { number createdAt title body } }
  }
  rateLimit { cost remaining resetAt }
}`;

interface TextPage {
  search: {
    issueCount: number;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: ({ number?: number; createdAt?: string; title?: string; body?: string | null } | null)[];
  };
}

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

export function issuesQuery(repo: string, from: Date, to: Date): string {
  return `repo:${repo} is:issue created:${iso(from)}..${iso(to)}`;
}

/** The creation range a repository's queries need: 12 months before the first, up to the last. */
export function neededRange(queryDates: string[], windowDays = WINDOW_DAYS): { from: Date; to: Date } {
  if (queryDates.length === 0) throw new Error("no queries");
  const times = queryDates.map((d) => Date.parse(d));
  return { from: new Date(Math.min(...times) - windowDays * 86_400_000), to: new Date(Math.max(...times)) };
}

export interface TextResult {
  issues: IssueText[];
  incomplete: string[];
}

/** Every issue created in [from, to], with title and body. Ranges over 1,000 results are halved. */
export async function issuesBetween(gql: GraphQL, repo: string, from: Date, to: Date, onPage?: (n: number) => void): Promise<TextResult> {
  const out: TextResult = { issues: [], incomplete: [] };
  const seen = new Set<number>();
  const range = async (a: Date, b: Date): Promise<void> => {
    const q = issuesQuery(repo, a, b);
    let page = await fetchPage(gql, q, null);
    const span = b.getTime() - a.getTime();
    if (page.search.issueCount > SEARCH_CAP) {
      if (span > MIN_SPLIT_MS) {
        const mid = new Date(a.getTime() + Math.floor(span / 2));
        await range(a, mid);
        await range(new Date(mid.getTime() + 1000), b);
        return;
      }
      out.incomplete.push(q);
    }
    for (;;) {
      for (const n of page.search.nodes) {
        if (!n || typeof n.number !== "number" || seen.has(n.number)) continue;
        seen.add(n.number);
        out.issues.push({ n: n.number, t: n.createdAt ?? "", title: n.title ?? "", body: (n.body ?? "").slice(0, MAX_BODY) });
      }
      onPage?.(out.issues.length);
      const info = page.search.pageInfo;
      if (!info.hasNextPage || !info.endCursor) break;
      page = await fetchPage(gql, q, info.endCursor);
    }
  };
  await range(from, to);
  out.issues.sort((x, y) => x.n - y.n);
  return out;
}

async function fetchPage(gql: GraphQL, q: string, after: string | null): Promise<TextPage> {
  for (let i = 0; ; i++) {
    try {
      return await gql.query<TextPage>(QUERY, { q, after, first: PAGE_SIZES[i] });
    } catch (e) {
      const timedOut = e instanceof GitHubError && /something went wrong|timeout/i.test(e.message);
      if (!timedOut || i + 1 >= PAGE_SIZES.length) throw e;
    }
  }
}

export function textFile(repo: string): string {
  return join("data", "text", `${repo.replace("/", "__")}.jsonl`);
}

export function readTexts(repo: string): IssueText[] {
  const f = textFile(repo);
  if (!existsSync(f)) throw new Error(`${f} is missing; run npm run fetch-text first`);
  return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as IssueText);
}

/** Pairs of a frozen query list, looked up in data/pairs. */
export function queriesOf(split: "dev" | "heldout"): Pair[] {
  const ids = readList(split === "dev" ? DEV_FILE : HELDOUT_FILE);
  const byRepo = new Map<string, Map<number, Pair>>();
  const out: Pair[] = [];
  for (const id of ids) {
    const [repo, num] = id.split("#") as [string, string];
    if (!byRepo.has(repo)) {
      const pairs = JSON.parse(readFileSync(join("data", "pairs", `${repo.replace("/", "__")}.json`), "utf8")) as Pair[];
      byRepo.set(repo, new Map(pairs.map((p) => [p.duplicate, p])));
    }
    const p = byRepo.get(repo)!.get(Number(num));
    if (!p) throw new Error(`${id} is in the ${split} list but not in data/pairs`);
    out.push(p);
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const get = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  const split = get("--split") ?? "dev";
  if (split !== "dev") throw new Error("only --split dev is fetched for now; held-out text is fetched once, just before its single scoring");
  const queries = queriesOf("dev");
  const wanted = get("--repos")?.split(",");
  const repos = [...new Set(queries.map((q) => q.repo))].filter((r) => !wanted || wanted.includes(r));
  const gql = new GraphQL({ token: loadToken(), maxRequests: Number(get("--max-requests") ?? 4000) });
  mkdirSync(join("data", "text"), { recursive: true });
  for (const repo of repos) {
    if (existsSync(textFile(repo))) {
      console.log(`${repo}: already fetched, skipped`);
      continue;
    }
    const { from, to } = neededRange(queries.filter((q) => q.repo === repo).map((q) => q.duplicateCreatedAt));
    let last = 0;
    const r = await issuesBetween(gql, repo, from, to, (n) => {
      if (n - last >= 5000) {
        last = n;
        console.log(`  ${repo}: ${n} issues so far`);
      }
    });
    const tmp = `${textFile(repo)}.part`;
    writeFileSync(tmp, "");
    for (const i of r.issues) appendFileSync(tmp, JSON.stringify(i) + "\n");
    renameSync(tmp, textFile(repo)); // a file only appears once the repository is complete
    console.log(`${repo}: ${r.issues.length} issues ${iso(from)}..${iso(to)}${r.incomplete.length ? `; INCOMPLETE ${r.incomplete.length}` : ""}; ${gql.requests} requests so far`);
  }
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/collect/text.ts")) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
