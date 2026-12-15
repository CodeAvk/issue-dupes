import { describe, expect, it } from "vitest";
import { prepare, stripRefs, tokenize } from "../src/rank/text.js";
import { Bm25Index } from "../src/rank/bm25.js";
import { rankOf, score } from "../src/eval/metrics.js";
import { bestParams, rankQueries, type QueryRanks } from "../src/eval/run.js";
import type { Pair } from "../src/collect/pairs.js";
import type { IssueText } from "../src/collect/text.js";

describe("stripRefs and prepare", () => {
  it("removes issue references and links", () => {
    expect(stripRefs("dup of #123, see microsoft/vscode#4567 and GH-9 or https://github.com/a/b/issues/1.").replace(/\s+/g, " ")).toBe(
      "dup of , see and or ",
    );
    expect(stripRefs("www.example.com/x ok")).toBe("  ok");
  });

  it("keeps colours, anchors inside words and plain numbers", () => {
    expect(stripRefs("color #fff and C# 12 and a&#39;b and page#2 and 42")).toBe("color #fff and C# 12 and a&#39;b and page#2 and 42");
  });

  it("joins title and body with a blank line", () => {
    expect(prepare(" Crash #5 ", "body https://x.y")).toBe("Crash\n\nbody");
  });
});

describe("tokenize", () => {
  it("lowercases, splits on punctuation, drops stop words and single characters", () => {
    expect(tokenize("The Editor CRASHES when saving a file.ts (v1.2)")).toEqual(["editor", "crashes", "saving", "file", "ts", "v1"]);
  });
  it("keeps non-English letters", () => {
    expect(tokenize("Fehler beim Speichern ändern")).toEqual(["fehler", "beim", "speichern", "ändern"]);
  });
});

const day = (d: number) => new Date(Date.UTC(2026, 0, 1) + d * 86_400_000).toISOString();
const doc = (n: number, d: number, title: string, body = ""): IssueText => ({ n, t: day(d), title, body });

describe("Bm25Index", () => {
  const docs = [
    doc(1, 0, "terminal crash on startup"),
    doc(2, 10, "theme colours wrong"),
    doc(3, 20, "terminal freezes when pasting"),
    doc(4, 30, "editor crash when saving large file"),
    doc(5, 400, "terminal crash again"), // created after the queries below
  ];
  const index = new Bm25Index(docs);

  it("lists candidates in the window, newest first, without the query time itself", () => {
    expect(index.candidates(Date.parse(day(30)))).toEqual([3, 2, 1]);
    expect(index.candidates(Date.parse(day(380)))).toEqual([4, 3]); // docs 1 and 2 are over 365 days old
  });

  it("ranks the matching issue first and gives every candidate a rank", () => {
    const r = index.rank("crash while saving a file", Date.parse(day(31)));
    expect(r.map((x) => x.n)[0]).toBe(4);
    expect(r).toHaveLength(4);
    expect(r.at(-1)!.score).toBe(0);
  });

  it("breaks ties, including no match at all, by newest first", () => {
    expect(index.rank("unrelated words", Date.parse(day(31))).map((x) => x.n)).toEqual([4, 3, 2, 1]);
  });

  it("takes word statistics only from the candidates", () => {
    // "terminal" is in 2 of 4 candidates before day 31; a later issue must not change the scores
    const without = new Bm25Index(docs.slice(0, 4)).rank("terminal crash", Date.parse(day(31)));
    expect(index.rank("terminal crash", Date.parse(day(31)))).toEqual(without);
  });

  it("returns nothing when there are no candidates", () => {
    expect(index.rank("crash", Date.parse(day(0)))).toEqual([]);
  });
});

describe("metrics", () => {
  it("scores recall at each cut-off and MRR", () => {
    const s = score([1, 3, 7, null]);
    expect(s.recall).toEqual({ 1: 0.25, 5: 0.5, 10: 0.75, 20: 0.75, 50: 0.75 });
    expect(s.mrr).toBeCloseTo((1 + 1 / 3 + 1 / 7) / 4);
    expect(score([]).mrr).toBe(0);
  });
  it("finds a rank", () => {
    expect(rankOf([9, 8, 7], 7)).toBe(3);
    expect(rankOf([9], 7)).toBeNull();
  });
});

describe("rankQueries", () => {
  const texts = [
    doc(1, 0, "terminal crash on startup"),
    doc(2, 10, "theme colours wrong"),
    doc(3, 20, "editor crash when saving large file"),
    doc(10, 40, "app closes when saving a big file", "crash"),
    doc(11, 41, "terminal crashes at startup"),
    doc(12, 42, "something"),
  ];
  const pair = (dup: number, orig: number, dd: number, od: number): Pair => ({
    repo: "a/b", duplicate: dup, original: orig, duplicateCreatedAt: day(dd), originalCreatedAt: day(od),
  });

  it("ranks originals and counts skips", () => {
    const { ranks, skipped } = rankQueries(
      [pair(10, 3, 40, 20), pair(11, 1, 41, 0), pair(99, 1, 50, 0), pair(12, 77, 42, 5), pair(12, 1, 42 + 400, 0)],
      () => texts,
      [{ k1: 1.2, b: 0.75 }],
    );
    expect(skipped).toEqual({ query_text_missing: 1, original_text_missing: 1, original_outside_window: 1 });
    expect(ranks.map((r) => [r.id, r.bm25["1.2/0.75"]])).toEqual([["a/b#10", 1], ["a/b#11", 1]]);
    expect(ranks[0]!.recency).toBe(1); // issue 3 is also the newest candidate before day 40
    expect(ranks[1]!.recency).toBe(4);
  });
});

describe("bestParams", () => {
  const r = (a: number | null, b: number | null): QueryRanks => ({ id: "x", repo: "a/b", recency: null, candidates: 1, bm25: { "1/0.5": a, "2/0.5": b } });
  const grid = [{ k1: 1, b: 0.5 }, { k1: 2, b: 0.5 }];
  it("prefers higher recall@5, then higher MRR, then the earlier grid point", () => {
    expect(bestParams([r(6, 5), r(6, 5)], grid)).toEqual({ k1: 2, b: 0.5 });
    expect(bestParams([r(2, 1), r(2, 1)], grid)).toEqual({ k1: 2, b: 0.5 });
    expect(bestParams([r(1, 1)], grid)).toEqual({ k1: 1, b: 0.5 });
  });
});
