/**
 * Gemini text embeddings (batchEmbedContents) on the free tier.
 *
 * One call takes at most 100 texts (measured 2026-12-08: 101 is refused with HTTP 400).
 * A 429 answer carries Google's quota details, which are kept: free-tier embedding limits are
 * not published, so these answers are how they are measured. Free-tier content may be used by
 * Google, so only public issue text or synthetic text is ever sent.
 */
import { existsSync, readFileSync } from "node:fs";

export const BASE = "https://generativelanguage.googleapis.com/v1beta/models";
export const MAX_BATCH = 100;
export const MODELS = ["gemini-embedding-001", "gemini-embedding-2"] as const;

export interface QuotaViolation {
  quotaMetric?: string;
  quotaId?: string;
  quotaValue?: string;
  quotaDimensions?: Record<string, string>;
}

export class GeminiError extends Error {
  constructor(
    readonly status: number,
    detail: string,
    readonly violations: QuotaViolation[] = [],
    readonly retryDelay: string | null = null,
  ) {
    super(`Gemini HTTP ${status}: ${detail}`);
  }
}

interface ErrorBody {
  error?: { message?: string; details?: { "@type"?: string; violations?: QuotaViolation[]; retryDelay?: string }[] };
}

/** Reads the message, quota violations and retry delay from a Gemini error body. */
export function parseError(status: number, text: string): GeminiError {
  let body: ErrorBody = {};
  try {
    body = JSON.parse(text) as ErrorBody;
  } catch {
    return new GeminiError(status, text.replace(/\s+/g, " ").slice(0, 300));
  }
  const details = body.error?.details ?? [];
  const violations = details.filter((d) => d["@type"]?.endsWith("QuotaFailure")).flatMap((d) => d.violations ?? []);
  const retry = details.find((d) => d["@type"]?.endsWith("RetryInfo"))?.retryDelay ?? null;
  const message = (body.error?.message ?? text).replace(/\s+/g, " ").slice(0, 300);
  return new GeminiError(status, message, violations, retry);
}

export interface EmbedOptions {
  apiKey: string;
  model: string;
  dimensions?: number;
  taskType?: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT" | "SEMANTIC_SIMILARITY";
  fetchImpl?: typeof fetch;
}

/** Embeds up to 100 texts in one call and returns one vector per text, in order. */
export async function embedBatch(texts: string[], opts: EmbedOptions): Promise<number[][]> {
  if (texts.length === 0) return [];
  if (texts.length > MAX_BATCH) throw new Error(`at most ${MAX_BATCH} texts per call, got ${texts.length}`);
  const model = `models/${opts.model}`;
  const requests = texts.map((text) => ({
    model,
    content: { parts: [{ text }] },
    ...(opts.dimensions ? { outputDimensionality: opts.dimensions } : {}),
    // gemini-embedding-2 takes no task type; the task goes in the text instead
    ...(opts.taskType && opts.model !== "gemini-embedding-2" ? { taskType: opts.taskType } : {}),
  }));
  const res = await (opts.fetchImpl ?? fetch)(`${BASE}/${opts.model}:batchEmbedContents`, {
    method: "POST",
    headers: { "x-goog-api-key": opts.apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ requests }),
  });
  const text = await res.text();
  if (res.status >= 400) throw parseError(res.status, text);
  const body = JSON.parse(text) as { embeddings?: { values: number[] }[] };
  const out = (body.embeddings ?? []).map((e) => e.values);
  if (out.length !== texts.length) throw new GeminiError(res.status, `asked for ${texts.length} embeddings, got ${out.length}`);
  return out;
}

/** The Gemini key from GEMINI_API_KEY, or from a `GEMINI_API_KEY=...` line in a .env file. Never logged. */
export function loadGeminiKey(envPaths = [".env"], env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.GEMINI_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  for (const p of envPaths) {
    if (!existsSync(p)) continue;
    for (const raw of readFileSync(p, "utf8").split(/\r?\n/)) {
      const m = raw.trim().match(/^GEMINI_API_KEY\s*=\s*["']?([^"'\s]+)["']?$/);
      if (m) return m[1]!;
    }
  }
  throw new Error("No Gemini key found. Set GEMINI_API_KEY or add it to .env");
}
