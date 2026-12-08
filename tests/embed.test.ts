import { describe, expect, it } from "vitest";
import { embedBatch, GeminiError, loadGeminiKey, parseError } from "../src/gemini/embed.js";
import { parseProbeArgs, runProbe, syntheticTexts } from "../src/gemini/probe.js";

const ok = (n: number) => new Response(JSON.stringify({ embeddings: Array.from({ length: n }, (_, i) => ({ values: [i, 0] })) }));

const QUOTA_429 = JSON.stringify({
  error: {
    code: 429,
    message: "You exceeded your current quota.",
    details: [
      {
        "@type": "type.googleapis.com/google.rpc.QuotaFailure",
        violations: [{ quotaMetric: "m/embed_requests", quotaId: "EmbedRequestsPerMinute", quotaValue: "100", quotaDimensions: { model: "x" } }],
      },
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "41s" },
    ],
  },
});

describe("embedBatch", () => {
  it("sends one request per text with the key in a header, and returns vectors in order", async () => {
    let url = "";
    let init: RequestInit = {};
    const fetchImpl = (async (u: string, i: RequestInit) => {
      url = u;
      init = i;
      return ok(2);
    }) as unknown as typeof fetch;
    const v = await embedBatch(["a", "b"], { apiKey: "k", model: "gemini-embedding-001", dimensions: 768, taskType: "RETRIEVAL_DOCUMENT", fetchImpl });
    expect(v).toEqual([[0, 0], [1, 0]]);
    expect(url).toMatch(/gemini-embedding-001:batchEmbedContents$/);
    expect(url).not.toContain("k");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("k");
    const body = JSON.parse(init.body as string);
    expect(body.requests[1]).toEqual({ model: "models/gemini-embedding-001", content: { parts: [{ text: "b" }] }, outputDimensionality: 768, taskType: "RETRIEVAL_DOCUMENT" });
  });

  it("leaves out the task type for gemini-embedding-2", async () => {
    let body = "";
    const fetchImpl = (async (_u: string, i: RequestInit) => {
      body = i.body as string;
      return ok(1);
    }) as unknown as typeof fetch;
    await embedBatch(["a"], { apiKey: "k", model: "gemini-embedding-2", taskType: "RETRIEVAL_QUERY", fetchImpl });
    expect(JSON.parse(body).requests[0].taskType).toBeUndefined();
  });

  it("refuses more than 100 texts before sending", async () => {
    await expect(embedBatch(Array(101).fill("x"), { apiKey: "k", model: "gemini-embedding-001" })).rejects.toThrow(/at most 100/);
  });

  it("does not call the API for no texts", async () => {
    expect(await embedBatch([], { apiKey: "k", model: "m", fetchImpl: (() => { throw new Error("called"); }) as unknown as typeof fetch })).toEqual([]);
  });

  it("fails when fewer vectors come back than texts sent", async () => {
    const fetchImpl = (async () => ok(1)) as unknown as typeof fetch;
    await expect(embedBatch(["a", "b"], { apiKey: "k", model: "m", fetchImpl })).rejects.toThrow(/got 1/);
  });

  it("throws a 429 with its quota details", async () => {
    const fetchImpl = (async () => new Response(QUOTA_429, { status: 429 })) as unknown as typeof fetch;
    const e = await embedBatch(["a"], { apiKey: "k", model: "m", fetchImpl }).catch((x) => x);
    expect(e).toBeInstanceOf(GeminiError);
    expect(e.status).toBe(429);
    expect(e.violations[0].quotaId).toBe("EmbedRequestsPerMinute");
    expect(e.retryDelay).toBe("41s");
  });
});

describe("parseError", () => {
  it("keeps a body that is not JSON as the message", () => {
    const e = parseError(500, "<html> oops </html>");
    expect(e.message).toBe("Gemini HTTP 500: <html> oops </html>");
    expect(e.violations).toEqual([]);
  });
});

describe("syntheticTexts", () => {
  it("is deterministic, distinct and of the asked length", () => {
    const a = syntheticTexts(100, 20, 3);
    expect(a).toEqual(syntheticTexts(100, 20, 3));
    expect(new Set(a).size).toBe(100);
    expect(a[0]!.split(" ")).toHaveLength(22); // "report 3-0:" plus 20 words
    expect(syntheticTexts(1, 20, 4)[0]).not.toBe(a[0]);
  });
});

describe("runProbe", () => {
  it("stops at the first 429 and reports it", async () => {
    let t = 0;
    let n = 0;
    const send = async () => {
      t += 1000;
      if (++n === 3) throw parseError(429, QUOTA_429);
    };
    const r = await runProbe(send, { maxBatches: 10, words: 5, now: () => t });
    expect(r.batchesOk).toBe(2);
    expect(r.textsOk).toBe(200);
    expect(r.stoppedBy).toBe("limit");
    expect(r.seconds).toBe(3);
    expect(r.error?.violations[0]?.quotaValue).toBe("100");
    expect(r.steps.map((s) => s.status)).toEqual([200, 200, 429]);
  });

  it("spaces batches when asked", async () => {
    let t = 0;
    const waits: number[] = [];
    const r = await runProbe(async () => { t += 500; }, {
      maxBatches: 3, words: 5, everySeconds: 61, now: () => t,
      sleep: async (ms) => { waits.push(ms); t += ms; },
    });
    expect(waits).toEqual([60_500, 60_500]);
    expect(r.steps.map((s) => s.ms)).toEqual([500, 61_500, 122_500]);
  });

  it("stops at the batch maximum without an error", async () => {
    const r = await runProbe(async () => {}, { maxBatches: 3, words: 5 });
    expect(r).toMatchObject({ batchesOk: 3, stoppedBy: "max_batches", error: null });
  });

  it("reports other HTTP errors as errors and rethrows non-HTTP failures", async () => {
    const r = await runProbe(async () => { throw new GeminiError(500, "x"); }, { maxBatches: 3, words: 5 });
    expect(r.stoppedBy).toBe("error");
    await expect(runProbe(async () => { throw new TypeError("fetch failed"); }, { maxBatches: 3, words: 5 })).rejects.toThrow(TypeError);
  });
});

describe("parseProbeArgs and loadGeminiKey", () => {
  it("defaults and validates", () => {
    expect(parseProbeArgs([])).toEqual({ model: "gemini-embedding-001", maxBatches: 40, words: 250, dims: 768, everySeconds: 0 });
    expect(() => parseProbeArgs(["--model", "gpt"])).toThrow(/model/);
    expect(() => parseProbeArgs(["--batches", "0"])).toThrow(/positive/);
  });
  it("reads the key from the environment", () => {
    expect(loadGeminiKey([], { GEMINI_API_KEY: "abc" })).toBe("abc");
    expect(() => loadGeminiKey(["nope.env"], {})).toThrow(/No Gemini key/);
  });
});
