import { describe, expect, it } from "vitest";
import type { Pair } from "../src/collect/pairs.js";
import { drawSamples, formatList, isDev, isHeldout, rng, sampleSeeded, DEV_PER_REPO, HELDOUT_PER_REPO } from "../src/eval/sample.js";

const pair = (repo: string, duplicate: number, created: string): Pair => ({
  repo,
  duplicate,
  original: 1,
  duplicateCreatedAt: created,
  originalCreatedAt: "2024-01-01T00:00:00Z",
});

describe("rng", () => {
  it("repeats for a seed and stays in [0, 1)", () => {
    const a = rng(7), b = rng(7);
    const xs = Array.from({ length: 1000 }, () => a());
    expect(xs).toEqual(Array.from({ length: 1000 }, () => b()));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThan(1);
    expect(rng(8)()).not.toBe(rng(7)());
  });
});

describe("sampleSeeded", () => {
  const many = Array.from({ length: 100 }, (_, i) => pair("a/b", i + 1, "2026-01-01T00:00:00Z"));

  it("draws the same items whatever the input order", () => {
    const s1 = sampleSeeded(many, 10, 3);
    const s2 = sampleSeeded([...many].reverse(), 10, 3);
    expect(s1).toEqual(s2);
    expect(new Set(s1.map((p) => p.duplicate)).size).toBe(10);
  });

  it("returns everything when there are fewer than asked, in number order", () => {
    expect(sampleSeeded(many.slice(0, 4).reverse(), 10, 3).map((p) => p.duplicate)).toEqual([1, 2, 3, 4]);
  });

  it("is not just the first items", () => {
    expect(sampleSeeded(many, 10, 3).map((p) => p.duplicate)).not.toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe("splits", () => {
  it("puts the cut-off dates on the right side", () => {
    expect(isDev(pair("a/b", 1, "2025-05-31T23:59:59Z"))).toBe(false);
    expect(isDev(pair("a/b", 1, "2025-06-01T00:00:00Z"))).toBe(true);
    expect(isDev(pair("a/b", 1, "2026-08-31T23:59:59Z"))).toBe(true);
    expect(isDev(pair("a/b", 1, "2026-09-01T00:00:00Z"))).toBe(false);
    expect(isHeldout(pair("a/b", 1, "2026-09-01T00:00:00Z"))).toBe(true);
  });
});

describe("drawSamples", () => {
  const repoPairs = (repo: string, dev: number, held: number) => [
    ...Array.from({ length: dev }, (_, i) => pair(repo, i + 1, "2026-01-01T00:00:00Z")),
    ...Array.from({ length: held }, (_, i) => pair(repo, 1000 + i, "2026-10-01T00:00:00Z")),
    pair(repo, 9999, "2024-01-01T00:00:00Z"), // before the dev window: never drawn
  ];

  it("caps each repository and never mixes splits", () => {
    const { dev, heldout } = drawSamples(new Map([["a/b", repoPairs("a/b", 40, 80)], ["c/d", repoPairs("c/d", 5, 3)]]));
    expect(dev.filter((p) => p.repo === "a/b")).toHaveLength(DEV_PER_REPO);
    expect(heldout.filter((p) => p.repo === "a/b")).toHaveLength(HELDOUT_PER_REPO);
    expect(dev.filter((p) => p.repo === "c/d")).toHaveLength(5);
    expect(heldout.filter((p) => p.repo === "c/d")).toHaveLength(3);
    expect(dev.every(isDev)).toBe(true);
    expect(heldout.every(isHeldout)).toBe(true);
    expect([...dev, ...heldout].some((p) => p.duplicate === 9999)).toBe(false);
  });

  it("does not change one repository's sample when another is added", () => {
    const one = drawSamples(new Map([["a/b", repoPairs("a/b", 40, 80)]]));
    const two = drawSamples(new Map([["z/z", repoPairs("z/z", 40, 80)], ["a/b", repoPairs("a/b", 40, 80)]]));
    expect(two.heldout.filter((p) => p.repo === "a/b")).toEqual(one.heldout);
  });
});

describe("formatList", () => {
  it("writes comment lines then one id per line", () => {
    expect(formatList([pair("a/b", 5, "2026-01-01T00:00:00Z")], ["hello"])).toBe("# hello\na/b#5\n");
  });
});
