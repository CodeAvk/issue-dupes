/** Ranking metrics over queries whose original has a known rank (1 = first). */

export const KS = [1, 5, 10, 20, 50] as const;

export interface Scores {
  queries: number;
  recall: Record<(typeof KS)[number], number>;
  mrr: number;
}

/** `ranks` holds the original's 1-based rank per query, or null when it was not ranked. */
export function score(ranks: (number | null)[]): Scores {
  const q = ranks.length;
  const recall = Object.fromEntries(KS.map((k) => [k, q ? ranks.filter((r) => r !== null && r <= k).length / q : 0])) as Scores["recall"];
  const mrr = q ? ranks.reduce<number>((s, r) => s + (r ? 1 / r : 0), 0) / q : 0;
  return { queries: q, recall, mrr };
}

/** The 1-based position of `target` in a ranked list of issue numbers, or null. */
export function rankOf(list: number[], target: number): number | null {
  const i = list.indexOf(target);
  return i < 0 ? null : i + 1;
}
