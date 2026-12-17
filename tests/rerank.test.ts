import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cosine, embedText, EMBED_CHARS, rerank, scoringKey, SCORINGS } from "../src/rank/rerank.js";
import { DailyTexts, EmbeddingCache, pacificDate } from "../src/gemini/cache.js";
import { batches, parseEmbedArgs, perMinuteWait, planQuery, spacingMs, withNetworkRetry, type Job } from "../src/gemini/run.js";
import { GeminiError } from "../src/gemini/embed.js";

describe("cosine", () => {
  it("is 1 for the same direction, 0 for orthogonal and for a zero vector", () => {
    expect(cosine([1, 2], [2, 4])).toBeCloseTo(1);
    expect(cosine([1, 0], [0, 3])).toBe(0);
    expect(cosine([0, 0], [1, 1])).toBe(0);
    expect(() => cosine([1], [1, 2])).toThrow(/lengths/);
  });
});

describe("rerank", () => {
  const bm25 = [{ n: 1, score: 9 }, { n: 2, score: 5 }, { n: 3, score: 1 }, { n: 4, score: 0.5 }];
  const vec: Record<number, number[]> = { 1: [0, 1], 2: [1, 0], 3: [0.9, 0.1], 4: [1, 0] };
  const q = [1, 0];

  it("re-orders only the top `depth` by cosine and keeps the rest in BM25 order", () => {
    expect(rerank(bm25, 3, q, (n) => vec[n], { kind: "cosine" })).toEqual([2, 3, 1, 4]);
  });

  it("blends with min-max normalised BM25", () => {
    // w = 0.25: issue 1 keeps its BM25 lead (0.75 vs 0.25 + 0.75 * 0.5 = 0.625)
    expect(rerank(bm25, 3, q, (n) => vec[n], { kind: "fusion", w: 0.25 })[0]).toBe(1);
    // w = 0.75: similarity wins
    expect(rerank(bm25, 3, q, (n) => vec[n], { kind: "fusion", w: 0.75 })[0]).toBe(2);
  });

  it("keeps BM25 order on ties", () => {
    expect(rerank(bm25, 4, [0, 0], (n) => vec[n], { kind: "cosine" })).toEqual([1, 2, 3, 4]);
  });

  it("fails loudly when an embedding is missing", () => {
    expect(() => rerank(bm25, 2, q, (n) => (n === 2 ? undefined : vec[n]), { kind: "cosine" })).toThrow(/issue 2/);
  });

  it("handles a list shorter than the depth", () => {
    expect(rerank(bm25.slice(0, 1), 20, q, (n) => vec[n], { kind: "cosine" })).toEqual([1]);
  });

  it("names the four scorings chosen between on dev", () => {
    expect(SCORINGS.map(scoringKey)).toEqual(["cosine", "fusion0.25", "fusion0.5", "fusion0.75"]);
  });
});

describe("embedText", () => {
  it("uses the shared preparation and cuts at the character limit", () => {
    expect(embedText("Crash #12", "see https://x.y")).toBe("Crash\n\nsee");
    expect(embedText("t", "x".repeat(10_000))).toHaveLength(EMBED_CHARS);
  });
});

describe("EmbeddingCache", () => {
  it("stores once and reads back from disk", () => {
    const file = join(mkdtempSync(join(tmpdir(), "emb-")), "m", "a__b.jsonl");
    const c = new EmbeddingCache(file);
    c.add("q:1", [1, 2]);
    c.add("q:1", [9, 9]);
    c.add("d:2", [3, 4]);
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);
    const again = new EmbeddingCache(file);
    expect(again.get("q:1")).toEqual([1, 2]);
    expect(again.size).toBe(2);
    expect(again.has("d:3")).toBe(false);
  });
});

describe("DailyTexts", () => {
  it("counts per Pacific day and refuses to pass the cap", () => {
    const file = join(mkdtempSync(join(tmpdir(), "day-")), "daily.json");
    let now = new Date("2026-12-11T07:00:00Z"); // still 2026-12-10 in Pacific time
    const d = new DailyTexts(file, 150, () => now);
    d.take(100);
    expect(d.left()).toBe(50);
    expect(() => d.take(51)).toThrow(/cap of 150/);
    now = new Date("2026-12-11T09:00:00Z"); // 2026-12-11 Pacific: a new day
    expect(d.left()).toBe(150);
    expect(pacificDate(now)).toBe("2026-12-11");
  });
});

describe("planQuery and batches", () => {
  const t = (n: number) => ({ n, t: "2026-01-01T00:00:00Z", title: `title ${n}`, body: "" });
  const byN = new Map([1, 2, 3, 4].map((n) => [n, t(n)]));

  it("lists the query first, skips cached and already planned texts", () => {
    const planned = new Set<string>(["d:3"]);
    const jobs = planQuery(t(4), [1, 2, 3], byN, (k) => k === "d:2", planned);
    expect(jobs.map((j) => [j.key, j.task])).toEqual([["q:4", "RETRIEVAL_QUERY"], ["d:1", "RETRIEVAL_DOCUMENT"]]);
    expect(planned.has("d:1")).toBe(true);
  });

  it("fails when a candidate has no text", () => {
    expect(() => planQuery(t(4), [99], byN, () => false, new Set())).toThrow(/99/);
  });

  it("never mixes task types in one batch and keeps batches within the size", () => {
    const j = (key: string, task: Job["task"]): Job => ({ key, text: key, task });
    const jobs = [j("q:1", "RETRIEVAL_QUERY"), j("d:1", "RETRIEVAL_DOCUMENT"), j("d:2", "RETRIEVAL_DOCUMENT"), j("d:3", "RETRIEVAL_DOCUMENT"), j("q:2", "RETRIEVAL_QUERY")];
    expect(batches(jobs, 2).map((b) => b.map((x) => x.key))).toEqual([["q:1"], ["d:1", "d:2"], ["d:3"], ["q:2"]]);
  });
});

describe("withNetworkRetry", () => {
  it("retries network failures but not HTTP errors", async () => {
    let n = 0;
    const waits: number[] = [];
    const ok = await withNetworkRetry(async () => { if (++n < 3) throw new TypeError("fetch failed"); return "ok"; }, 4, async (ms) => waits.push(ms));
    expect(ok).toBe("ok");
    expect(waits).toEqual([5000, 10000]);
    let m = 0;
    await expect(withNetworkRetry(async () => { m++; throw new GeminiError(429, "quota"); }, 4, async () => {})).rejects.toThrow(/429/);
    expect(m).toBe(1);
    await expect(withNetworkRetry(async () => { throw new TypeError("fetch failed"); }, 2, async () => {})).rejects.toThrow(/fetch failed/);
  });
});

describe("perMinuteWait", () => {
  const err = (ids: string[], retryDelay: string | null = "24s") =>
    new GeminiError(429, "quota", ids.map((quotaId) => ({ quotaId })), retryDelay);
  it("waits out per-minute limits, a few times at most", () => {
    expect(perMinuteWait(err(["EmbedContentTokensPerMinutePerProjectPerModel-FreeTier"]), 0)).toBe(26_000);
    expect(perMinuteWait(err(["EmbedContentRequestsPerMinutePerUserPerProjectPerModel-FreeTier"], null), 1)).toBe(62_000);
    expect(perMinuteWait(err(["EmbedContentTokensPerMinutePerProjectPerModel-FreeTier"]), 3)).toBeNull();
  });
  it("stops on a daily or unknown limit", () => {
    expect(perMinuteWait(err(["EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier"]), 0)).toBeNull();
    expect(perMinuteWait(err(["EmbedContentTokensPerMinutePerProjectPerModel-FreeTier", "EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier"]), 0)).toBeNull();
    expect(perMinuteWait(err([]), 0)).toBeNull();
  });
});

describe("spacingMs", () => {
  it("scales the pause with the batch size", () => {
    expect(spacingMs(100)).toBe(62_000);
    expect(spacingMs(20)).toBe(12_400);
    expect(spacingMs(1)).toBe(620);
    expect(spacingMs(20, 40_000)).toBe(62_000); // characters dominate
    expect(spacingMs(20, 20_000)).toBe(31_000);
  });

  it("splits batches that would pass the character budget", () => {
    const j = (key: string, len: number): Job => ({ key, text: "x".repeat(len), task: "RETRIEVAL_DOCUMENT" });
    expect(batches([j("d:1", 30), j("d:2", 30), j("d:3", 50)], 100, 70).map((b) => b.map((x) => x.key))).toEqual([["d:1", "d:2"], ["d:3"]]);
  });
});

describe("parseEmbedArgs", () => {
  it("needs a known model, refuses held-out and bad depths", () => {
    expect(parseEmbedArgs(["--model", "gemini-embedding-2"])).toEqual({ split: "dev", model: "gemini-embedding-2", depth: 50 });
    expect(() => parseEmbedArgs([])).toThrow(/--model/);
    expect(() => parseEmbedArgs(["--model", "gemini-embedding-001", "--split", "heldout"])).toThrow(/held-out/);
    expect(() => parseEmbedArgs(["--model", "gemini-embedding-001", "--depth", "0"])).toThrow(/depth/);
  });
});
