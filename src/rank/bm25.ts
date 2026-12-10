/**
 * BM25 over one repository's issues, ranking only what a tool could have seen at query time:
 * the issues created in the 12 months before the query. Document frequencies, the document
 * count and the average length are computed over those same candidates, so no statistics
 * come from issues filed later.
 */
import { prepare, tokenize } from "./text.js";

export interface Doc {
  n: number; // issue number
  t: number; // created, ms since epoch
}

export interface Bm25Params {
  k1: number;
  b: number;
}

export const DEFAULT_BM25: Bm25Params = { k1: 1.2, b: 0.75 };
export const WINDOW_MS = 365 * 86_400_000;

export interface Ranked {
  n: number;
  score: number;
}

/** The first index whose value is >= x, in an ascending array. */
function lowerBound(a: ArrayLike<number>, x: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export class Bm25Index {
  readonly docs: Doc[]; // sorted by creation time
  private readonly times: Float64Array;
  private readonly lenPrefix: Float64Array; // lenPrefix[i] = total length of docs[0..i)
  private readonly postings = new Map<string, { doc: number[]; tf: number[] }>();
  private readonly byNumber = new Map<number, number>();

  constructor(items: { n: number; t: string; title: string; body: string }[]) {
    const sorted = [...items].sort((x, y) => Date.parse(x.t) - Date.parse(y.t) || x.n - y.n);
    this.docs = sorted.map((i) => ({ n: i.n, t: Date.parse(i.t) }));
    this.times = Float64Array.from(this.docs, (d) => d.t);
    this.lenPrefix = new Float64Array(sorted.length + 1);
    sorted.forEach((item, i) => {
      this.byNumber.set(item.n, i);
      const tokens = tokenize(prepare(item.title, item.body));
      this.lenPrefix[i + 1] = this.lenPrefix[i]! + tokens.length;
      const tf = new Map<string, number>();
      for (const tok of tokens) tf.set(tok, (tf.get(tok) ?? 0) + 1);
      for (const [tok, f] of tf) {
        let p = this.postings.get(tok);
        if (!p) this.postings.set(tok, (p = { doc: [], tf: [] }));
        p.doc.push(i);
        p.tf.push(f);
      }
    });
  }

  has(n: number): boolean {
    return this.byNumber.has(n);
  }

  /** Index range [lo, hi) of the issues created in the window before `at`. */
  window(at: number, windowMs = WINDOW_MS): [number, number] {
    return [lowerBound(this.times, at - windowMs), lowerBound(this.times, at)];
  }

  /** Candidate issue numbers for a query created at `at`, newest first. */
  candidates(at: number, windowMs = WINDOW_MS): number[] {
    const [lo, hi] = this.window(at, windowMs);
    const out: number[] = [];
    for (let i = hi - 1; i >= lo; i--) out.push(this.docs[i]!.n);
    return out;
  }

  /**
   * All candidates of a query, best first. Candidates without any query word score 0 and
   * follow in newest-first order, so every candidate gets a rank.
   */
  rank(queryText: string, at: number, params: Bm25Params = DEFAULT_BM25, windowMs = WINDOW_MS): Ranked[] {
    const [lo, hi] = this.window(at, windowMs);
    const N = hi - lo;
    if (N <= 0) return [];
    const avgdl = (this.lenPrefix[hi]! - this.lenPrefix[lo]!) / N || 1;
    const scores = new Map<number, number>();
    for (const term of new Set(tokenize(queryText))) {
      const p = this.postings.get(term);
      if (!p) continue;
      const a = lowerBound(p.doc, lo), z = lowerBound(p.doc, hi);
      const df = z - a;
      if (df === 0) continue;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      for (let k = a; k < z; k++) {
        const i = p.doc[k]!, f = p.tf[k]!;
        const len = this.lenPrefix[i + 1]! - this.lenPrefix[i]!;
        const s = (idf * f * (params.k1 + 1)) / (f + params.k1 * (1 - params.b + (params.b * len) / avgdl));
        scores.set(i, (scores.get(i) ?? 0) + s);
      }
    }
    const out: { i: number; score: number }[] = [];
    for (let i = lo; i < hi; i++) out.push({ i, score: scores.get(i) ?? 0 });
    // ties (including all zeros) go to the newer issue
    out.sort((x, y) => y.score - x.score || y.i - x.i);
    return out.map(({ i, score }) => ({ n: this.docs[i]!.n, score }));
  }
}
