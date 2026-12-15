/**
 * Re-ranking BM25's top candidates by embedding similarity (VALIDATION_PLAN.md, method 3).
 *
 * Only the first `depth` BM25 results are re-ordered; the rest keep BM25's order, so the
 * re-ranker can never lose an original that BM25 ranked below the cut. The score is either the
 * cosine similarity alone, or `w * cosine + (1 - w) * BM25` with BM25 min-max normalised over
 * the re-ranked list. Ties keep BM25's order.
 */
import type { Ranked } from "./bm25.js";
import { prepare } from "./text.js";

/** How many BM25 results are re-ranked: 50, by the owner's decision of 2026-12-15 (was 20). */
export const RERANK_DEPTH = 50;

/** Embeddings read at most this many characters of prepared text (fixed 2026-12-09). */
export const EMBED_CHARS = 4000;

export type Scoring = { kind: "cosine" } | { kind: "fusion"; w: number };

export const SCORINGS: Scoring[] = [{ kind: "cosine" }, ...[0.25, 0.5, 0.75].map((w) => ({ kind: "fusion" as const, w }))];

export const scoringKey = (s: Scoring) => (s.kind === "cosine" ? "cosine" : `fusion${s.w}`);

export function embedText(title: string, body: string): string {
  return prepare(title, body).slice(0, EMBED_CHARS);
}

export function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) throw new Error(`vector lengths differ: ${a.length} vs ${b.length}`);
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * The full ranking after re-ranking the top `depth`. `docVec` must return a vector for every
 * issue in the top `depth`; a missing one is an error, never a silent skip.
 */
export function rerank(
  bm25: Ranked[],
  depth: number,
  queryVec: number[],
  docVec: (n: number) => number[] | undefined,
  scoring: Scoring,
): number[] {
  const head = bm25.slice(0, depth);
  const max = Math.max(...head.map((r) => r.score), 0);
  const min = Math.min(...head.map((r) => r.score), 0);
  const scored = head.map((r, pos) => {
    const v = docVec(r.n);
    if (!v) throw new Error(`no embedding for issue ${r.n}`);
    const cos = cosine(queryVec, v);
    const norm = max > min ? (r.score - min) / (max - min) : 0;
    const s = scoring.kind === "cosine" ? cos : scoring.w * cos + (1 - scoring.w) * norm;
    return { n: r.n, s, pos };
  });
  scored.sort((x, y) => y.s - x.s || x.pos - y.pos);
  return [...scored.map((x) => x.n), ...bm25.slice(depth).map((r) => r.n)];
}
