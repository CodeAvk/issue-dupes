/**
 * npm run sample-queries
 *
 * Draws the queries that will be embedded, once, and freezes them as id lists in eval/.
 * The free embedding quota (1,000 texts a day per model, docs/GEMINI.md) cannot cover every
 * pair, so a seeded random sample is taken per repository, capped so no repository dominates.
 * The files are never overwritten: later collections cannot change which queries are scored.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Pair } from "../collect/pairs.js";

/** Fixed in VALIDATION_PLAN.md on 2026-12-09, before any scoring. */
export const SPLIT_DATE = "2026-09-01";
export const DEV_FROM = "2025-06-01";
export const DEV_PER_REPO = 15;
export const HELDOUT_PER_REPO = 50;
export const SEED = 20261209;
export const DEV_FILE = "eval/dev-queries.txt";
export const HELDOUT_FILE = "eval/heldout-queries.txt";

/** mulberry32: a small seeded generator, so the sample can be redrawn exactly. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Up to `n` items, chosen by a seeded shuffle of the items sorted by duplicate number. */
export function sampleSeeded(pairs: Pair[], n: number, seed: number): Pair[] {
  const sorted = [...pairs].sort((a, b) => a.duplicate - b.duplicate);
  const next = rng(seed);
  for (let i = sorted.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [sorted[i], sorted[j]] = [sorted[j]!, sorted[i]!];
  }
  return sorted.slice(0, n).sort((a, b) => a.duplicate - b.duplicate);
}

export const queryId = (p: Pair) => `${p.repo}#${p.duplicate}`;

export function isDev(p: Pair): boolean {
  return p.duplicateCreatedAt >= DEV_FROM && p.duplicateCreatedAt < SPLIT_DATE;
}

export function isHeldout(p: Pair): boolean {
  return p.duplicateCreatedAt >= SPLIT_DATE;
}

/** Draws both samples. Each repository gets its own seed, so adding one leaves the others unchanged. */
export function drawSamples(byRepo: Map<string, Pair[]>, seed = SEED): { dev: Pair[]; heldout: Pair[] } {
  const dev: Pair[] = [];
  const heldout: Pair[] = [];
  for (const [repo, pairs] of [...byRepo].sort(([a], [b]) => a.localeCompare(b))) {
    const s = seed + [...repo].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0);
    dev.push(...sampleSeeded(pairs.filter(isDev), DEV_PER_REPO, s));
    heldout.push(...sampleSeeded(pairs.filter(isHeldout), HELDOUT_PER_REPO, s + 1));
  }
  return { dev, heldout };
}

export function formatList(pairs: Pair[], header: string[]): string {
  return [...header.map((h) => `# ${h}`), ...pairs.map(queryId)].join("\n") + "\n";
}

/** The ids in a frozen list, without comments. */
export function readList(file: string): string[] {
  return readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

function loadPairs(dir = join("data", "pairs")): Map<string, Pair[]> {
  const out = new Map<string, Pair[]>();
  for (const f of readdirSync(dir)) {
    if (!f.endsWith(".json") || f === "summary.json") continue;
    const pairs = JSON.parse(readFileSync(join(dir, f), "utf8")) as Pair[];
    if (pairs.length) out.set(pairs[0]!.repo, pairs);
  }
  return out;
}

function main() {
  for (const f of [DEV_FILE, HELDOUT_FILE]) {
    if (existsSync(f)) throw new Error(`${f} exists and is frozen; it is never redrawn`);
  }
  const { dev, heldout } = drawSamples(loadPairs());
  const today = new Date().toISOString().slice(0, 10);
  const common = [`drawn ${today} by npm run sample-queries, seed ${SEED}`, "format: owner/repo#duplicate-issue-number"];
  mkdirSync("eval", { recursive: true });
  writeFileSync(DEV_FILE, formatList(dev, [`dev queries: duplicates created ${DEV_FROM} to before ${SPLIT_DATE}, up to ${DEV_PER_REPO} per repository`, ...common]));
  writeFileSync(HELDOUT_FILE, formatList(heldout, [`held-out queries: duplicates created from ${SPLIT_DATE}, up to ${HELDOUT_PER_REPO} per repository; scored once`, ...common]));
  const count = (ps: Pair[]) => {
    const n = new Map<string, number>();
    for (const p of ps) n.set(p.repo, (n.get(p.repo) ?? 0) + 1);
    return [...n].map(([r, k]) => `${r} ${k}`).join(", ");
  };
  console.log(`dev ${dev.length}: ${count(dev)}`);
  console.log(`held-out ${heldout.length}: ${count(heldout)}`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/eval/sample.ts")) {
  try {
    main();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
