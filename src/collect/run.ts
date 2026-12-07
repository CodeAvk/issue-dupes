/**
 * npm run collect -- [--repos owner/a,owner/b] [--from 2024-12-01] [--to 2026-12-07] [--max-requests 2000]
 *
 * Writes data/pairs/<owner>__<name>.json (pairs: ids and dates only) and data/pairs/summary.json
 * (counts of everything read and excluded). data/ is git-ignored.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GraphQL, loadToken } from "../github/graphql.js";
import { REASONS, toPairs, DEFAULT_FLOOD, type PairResult } from "./pairs.js";
import { duplicatesBetween } from "./search.js";

/** The repositories sampled in PRODUCT_RESEARCH.md on 2026-12-07. */
export const DEFAULT_REPOS = [
  "microsoft/vscode",
  "flutter/flutter",
  "golang/go",
  "home-assistant/core",
  "rust-lang/rust",
  "python/cpython",
  "pytorch/pytorch",
  "vercel/next.js",
];

/**
 * Every duplicate ever filed: close-as-duplicate reached GitHub's interface on 2024-12-12, but
 * older issues closed that way since then still name their original.
 */
export const DEFAULT_FROM = "2008-01-01";

export interface CollectArgs {
  repos: string[];
  from: Date;
  to: Date;
  maxRequests: number;
}

export function parseCollectArgs(argv: string[], today = new Date()): CollectArgs {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const repos = (get("--repos")?.split(",") ?? DEFAULT_REPOS).map((r) => r.trim()).filter(Boolean);
  for (const r of repos) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(r)) throw new Error(`not a repository: ${r}`);
  }
  const date = (s: string, name: string) => {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new Error(`bad ${name} date: ${s}`);
    return d;
  };
  const from = date(get("--from") ?? DEFAULT_FROM, "--from");
  const to = get("--to") ? date(get("--to")!, "--to") : today;
  if (from >= to) throw new Error("--from must be before --to");
  const maxRequests = Number(get("--max-requests") ?? 2000);
  if (!Number.isInteger(maxRequests) || maxRequests < 1) throw new Error("--max-requests must be a positive integer");
  return { repos, from, to, maxRequests };
}

export function summaryRow(repo: string, r: PairResult, notDuplicate: number, incomplete: number) {
  return { repo, read: r.read, pairs: r.pairs.length, ...r.excluded, floodAuthors: r.floodAuthors, notDuplicate, incomplete };
}

async function main() {
  const args = parseCollectArgs(process.argv.slice(2));
  const gql = new GraphQL({ token: loadToken(), maxRequests: args.maxRequests });
  const dir = join("data", "pairs");
  mkdirSync(dir, { recursive: true });
  const rows = [];
  for (const repo of args.repos) {
    const found = await duplicatesBetween(gql, repo, args.from, args.to);
    const result = toPairs(repo, found.issues, DEFAULT_FLOOD);
    writeFileSync(join(dir, `${repo.replace("/", "__")}.json`), JSON.stringify(result.pairs, null, 1) + "\n");
    const row = summaryRow(repo, result, found.notDuplicate, found.incomplete.length);
    rows.push(row);
    console.log(
      `${repo}: read ${row.read}, pairs ${row.pairs}; excluded ` +
        REASONS.map((r) => `${r} ${result.excluded[r]}`).join(", ") +
        (row.incomplete ? `; INCOMPLETE ranges ${row.incomplete}` : ""),
    );
  }
  const summary = {
    collectedAt: new Date().toISOString(),
    from: args.from.toISOString(),
    to: args.to.toISOString(),
    floodRule: DEFAULT_FLOOD,
    requests: gql.requests,
    rateLimitPoints: gql.pointsUsed,
    repos: rows,
  };
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 1) + "\n");
  const total = rows.reduce((s, r) => s + r.pairs, 0);
  console.log(`total pairs ${total} from ${rows.length} repositories; ${gql.requests} requests, ${gql.pointsUsed} points`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/collect/run.ts")) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
