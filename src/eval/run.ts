/**
 * npm run evaluate -- --split dev
 *
 * Scores the baselines on the frozen dev queries: most recent first, and BM25 over a small
 * grid of (k1, b), the best of which is chosen on dev by recall@5 (then MRR). Held-out is
 * refused here: it is scored once, with every method frozen, by a later command.
 * Writes eval/dev-baselines.json (numbers and issue ids only).
 */
import { writeFileSync } from "node:fs";
import type { Pair } from "../collect/pairs.js";
import { queriesOf, readTexts, type IssueText } from "../collect/text.js";
import { Bm25Index, DEFAULT_BM25, WINDOW_MS, type Bm25Params } from "../rank/bm25.js";
import { prepare } from "../rank/text.js";
import { KS, rankOf, score, type Scores } from "./metrics.js";

export const GRID: Bm25Params[] = [0.9, 1.2, 1.5, 2.0].flatMap((k1) => [0.5, 0.75, 0.9].map((b) => ({ k1, b })));

export type Skip = "query_text_missing" | "original_text_missing" | "original_outside_window";

export interface QueryRanks {
  id: string;
  repo: string;
  recency: number | null;
  bm25: Record<string, number | null>; // key "k1/b"
  candidates: number;
}

export const paramKey = (p: Bm25Params) => `${p.k1}/${p.b}`;

/** Ranks of each query's original under every method, plus counted skips. */
export function rankQueries(
  queries: Pair[],
  textsOf: (repo: string) => IssueText[],
  grid: Bm25Params[] = GRID,
): { ranks: QueryRanks[]; skipped: Record<Skip, number> } {
  const skipped: Record<Skip, number> = { query_text_missing: 0, original_text_missing: 0, original_outside_window: 0 };
  const ranks: QueryRanks[] = [];
  for (const repo of [...new Set(queries.map((q) => q.repo))]) {
    const texts = textsOf(repo);
    const byN = new Map(texts.map((t) => [t.n, t]));
    const index = new Bm25Index(texts);
    for (const q of queries.filter((x) => x.repo === repo)) {
      const qt = byN.get(q.duplicate);
      if (!qt) { skipped.query_text_missing++; continue; }
      const at = Date.parse(q.duplicateCreatedAt);
      const orig = Date.parse(q.originalCreatedAt);
      // the window is checked first: originals older than 12 months were never downloaded
      if (orig < at - WINDOW_MS || orig >= at) { skipped.original_outside_window++; continue; }
      if (!index.has(q.original)) { skipped.original_text_missing++; continue; }
      const text = prepare(qt.title, qt.body);
      const cands = index.candidates(at);
      const bm25: Record<string, number | null> = {};
      for (const p of grid) bm25[paramKey(p)] = rankOf(index.rank(text, at, p).map((r) => r.n), q.original);
      ranks.push({ id: `${repo}#${q.duplicate}`, repo, recency: rankOf(cands, q.original), bm25, candidates: cands.length });
    }
  }
  return { ranks, skipped };
}

/** The grid point with the best recall@5, then MRR, then the default's position in the grid. */
export function bestParams(ranks: QueryRanks[], grid: Bm25Params[] = GRID): Bm25Params {
  let best = grid[0]!, bestS: Scores | null = null;
  for (const p of grid) {
    const s = score(ranks.map((r) => r.bm25[paramKey(p)] ?? null));
    if (!bestS || s.recall[5] > bestS.recall[5] + 1e-12 || (Math.abs(s.recall[5] - bestS.recall[5]) <= 1e-12 && s.mrr > bestS.mrr + 1e-12)) {
      best = p;
      bestS = s;
    }
  }
  return best;
}

const pct = (x: number) => (100 * x).toFixed(1).padStart(5);
export function row(label: string, s: Scores): string {
  return `${label.padEnd(28)} ${String(s.queries).padStart(4)}  ${KS.map((k) => pct(s.recall[k])).join("  ")}  ${s.mrr.toFixed(3)}`;
}

function main() {
  const argv = process.argv.slice(2);
  const split = argv.includes("--split") ? argv[argv.indexOf("--split") + 1] : "dev";
  if (split !== "dev") throw new Error("only the dev split is scored here; held-out is scored once, later, with every method frozen");
  const queries = queriesOf("dev");
  const { ranks, skipped } = rankQueries(queries, readTexts);
  const best = bestParams(ranks);
  const methods: [string, (r: QueryRanks) => number | null][] = [
    ["most recent first", (r) => r.recency],
    [`BM25 default ${paramKey(DEFAULT_BM25)}`, (r) => r.bm25[paramKey(DEFAULT_BM25)] ?? null],
    [`BM25 tuned ${paramKey(best)}`, (r) => r.bm25[paramKey(best)] ?? null],
  ];
  console.log(`dev: ${queries.length} queries, ${ranks.length} scored; skipped ${JSON.stringify(skipped)}`);
  console.log(`${"method".padEnd(28)} ${"n".padStart(4)}  ${KS.map((k) => `R@${k}`.padStart(5)).join("  ")}  MRR`);
  const overall = Object.fromEntries(methods.map(([m, f]) => [m, score(ranks.map(f))]));
  for (const [m] of methods) console.log(row(m, overall[m]!));
  const perRepo: Record<string, Record<string, Scores>> = {};
  for (const repo of [...new Set(ranks.map((r) => r.repo))].sort()) {
    const rs = ranks.filter((r) => r.repo === repo);
    perRepo[repo] = Object.fromEntries(methods.map(([m, f]) => [m, score(rs.map(f))]));
    console.log(`\n${repo} (median ${median(rs.map((r) => r.candidates))} candidates)`);
    for (const [m] of methods) console.log(row(m, perRepo[repo]![m]!));
  }
  const grid = Object.fromEntries(GRID.map((p) => [paramKey(p), score(ranks.map((r) => r.bm25[paramKey(p)] ?? null))]));
  writeFileSync(
    "eval/dev-baselines.json",
    JSON.stringify({ split: "dev", queries: queries.length, scored: ranks.length, skipped, chosenBm25: best, overall, perRepo, grid, ranks }, null, 1) + "\n",
  );
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)]! : 0;
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/eval/run.ts")) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
