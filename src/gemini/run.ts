/**
 * npm run embed -- --model gemini-embedding-001 [--depth 50] [--split dev]
 *
 * Embeds what the re-ranker needs for the frozen dev queries: each scored query and its BM25
 * top `depth` (BM25 with the parameters frozen in eval/dev-baselines.json). Already-cached
 * texts are skipped; batches are paced under the per-minute limits (100 texts and 30,000 tokens),
 * and the run stops before the daily cap, to resume the next day. Held-out is refused.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { queriesOf, readTexts, type IssueText } from "../collect/text.js";
import { Bm25Index, WINDOW_MS, type Bm25Params } from "../rank/bm25.js";
import { embedText, RERANK_DEPTH } from "../rank/rerank.js";
import { prepare } from "../rank/text.js";
import { DailyTexts, EmbeddingCache } from "./cache.js";
import { embedBatch, GeminiError, loadGeminiKey, MAX_BATCH, MODELS } from "./embed.js";

export interface Job {
  key: string; // "q:<n>" or "d:<n>"
  text: string;
  task: "RETRIEVAL_QUERY" | "RETRIEVAL_DOCUMENT";
}

/** Texts still missing for one query, query first; repeats across queries are listed once. */
export function planQuery(query: IssueText, top: number[], byN: Map<number, IssueText>, has: (k: string) => boolean, planned: Set<string>): Job[] {
  const jobs: Job[] = [];
  const push = (key: string, t: IssueText, task: Job["task"]) => {
    if (has(key) || planned.has(key)) return;
    planned.add(key);
    jobs.push({ key, text: embedText(t.title, t.body), task });
  };
  push(`q:${query.n}`, query, "RETRIEVAL_QUERY");
  for (const n of top) {
    const t = byN.get(n);
    if (!t) throw new Error(`candidate ${n} has no text`);
    push(`d:${n}`, t, "RETRIEVAL_DOCUMENT");
  }
  return jobs;
}

/**
 * Free tier, measured 2026-12-14: 30,000 tokens a minute per model, besides 100 texts a minute.
 * Tokens were first budgeted as characters / 2; on 2026-12-15 a batch of 60,000 characters was
 * still refused, so the budget is now 40,000 characters a minute (1.33 characters per token).
 */
export const CHARS_PER_MINUTE = 40_000;

export const chars = (b: Job[]) => b.reduce((n, j) => n + j.text.length, 0);

/** Batches of one task type, at most `size` texts and `maxChars` characters, in order. */
export function batches(jobs: Job[], size = MAX_BATCH, maxChars = CHARS_PER_MINUTE): Job[][] {
  const out: Job[][] = [];
  for (const j of jobs) {
    const last = out.at(-1);
    if (last && last.length < size && last[0]!.task === j.task && chars(last) + j.text.length <= maxChars) last.push(j);
    else out.push([j]);
  }
  return out;
}

export function parseEmbedArgs(argv: string[]) {
  const get = (f: string) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : undefined);
  const split = get("--split") ?? "dev";
  if (split !== "dev") throw new Error("only dev is embedded here; held-out is embedded once, after every choice is frozen");
  const model = get("--model") ?? "";
  if (!(MODELS as readonly string[]).includes(model)) throw new Error(`--model must be one of ${MODELS.join(", ")}`);
  const depth = Number(get("--depth") ?? RERANK_DEPTH);
  if (!Number.isInteger(depth) || depth < 1 || depth > 100) throw new Error("--depth must be an integer from 1 to 100");
  return { split, model, depth };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * How long to wait before retrying a 429, or null to stop: only per-minute quotas are waited
 * out, at most 3 times per batch; a per-day quota (or an unknown one) ends the run.
 */
export function perMinuteWait(e: GeminiError, attempt: number): number | null {
  const ids = e.violations.map((v) => v.quotaId ?? "");
  if (attempt >= 3 || ids.length === 0 || !ids.every((id) => id.includes("PerMinute"))) return null;
  const secs = Number((e.retryDelay ?? "").replace(/s$/, ""));
  return (Number.isFinite(secs) && secs > 0 ? secs : 60) * 1000 + 2000;
}

/** Retries network failures ("fetch failed"), not HTTP errors, with growing pauses. */
export async function withNetworkRetry<T>(f: () => Promise<T>, tries = 4, wait: (ms: number) => Promise<unknown> = sleep): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (e instanceof GeminiError || i + 1 >= tries) throw e;
      await wait(5000 * 2 ** i);
    }
  }
}

/**
 * The pause after a batch: whichever per-minute limit it uses more of, texts (100) or
 * characters (60,000), scaled to 62 seconds for a full minute's worth.
 */
export function spacingMs(texts: number, characters = 0): number {
  return Math.ceil(Math.max(texts / MAX_BATCH, characters / CHARS_PER_MINUTE) * 62_000);
}

async function main() {
  const { model, depth } = parseEmbedArgs(process.argv.slice(2));
  const apiKey = loadGeminiKey();
  const frozen = JSON.parse(readFileSync("eval/dev-baselines.json", "utf8")) as { chosenBm25: Bm25Params };
  const daily = new DailyTexts(join("data", "embeddings", model, "daily.json"));
  const queries = queriesOf("dev");
  let sent = 0, nextSend = 0, done = 0, total = 0;
  for (const repo of [...new Set(queries.map((q) => q.repo))]) {
    const texts = readTexts(repo);
    const byN = new Map(texts.map((t) => [t.n, t]));
    const index = new Bm25Index(texts);
    const cache = EmbeddingCache.for(model, repo);
    const planned = new Set<string>();
    const jobs: Job[] = [];
    for (const q of queries.filter((x) => x.repo === repo)) {
      const at = Date.parse(q.duplicateCreatedAt);
      if (Date.parse(q.originalCreatedAt) < at - WINDOW_MS) continue; // dropped from scoring, as in evaluate
      const qt = byN.get(q.duplicate);
      if (!qt) continue;
      total++;
      const top = index.rank(prepare(qt.title, qt.body), at, frozen.chosenBm25).slice(0, depth).map((r) => r.n);
      const mine = planQuery(qt, top, byN, (k) => cache.has(k), planned);
      if (mine.length === 0) done++;
      jobs.push(...mine);
    }
    for (const batch of batches(jobs)) {
      if (daily.left() < batch.length) {
        console.log(`daily cap reached after ${sent} texts; ${done}/${total} queries complete so far. Run again after midnight Pacific.`);
        return;
      }
      const wait = nextSend - Date.now();
      if (wait > 0) await sleep(wait);
      daily.take(batch.length);
      nextSend = Date.now() + spacingMs(batch.length, chars(batch));
      let vecs: number[][] | null = null;
      for (let attempt = 0; !vecs; attempt++) {
        try {
          vecs = await withNetworkRetry(() => embedBatch(batch.map((j) => j.text), { apiKey, model, dimensions: 768, taskType: batch[0]!.task }));
        } catch (e) {
          if (!(e instanceof GeminiError) || e.status !== 429) throw e;
          const q = e.violations.map((v) => `${v.quotaId} = ${v.quotaValue ?? "?"}`).join("; ");
          const wait = perMinuteWait(e, attempt);
          if (wait === null) {
            console.log(`stopped by a 429 after ${sent} texts this run (batch of ${batch.length}, ${chars(batch)} characters): ${q || e.message.slice(0, 200)}; retry after ${e.retryDelay ?? "?"}`);
            return;
          }
          console.log(`per-minute 429 (${q}); waiting ${Math.round(wait / 1000)} s`);
          await sleep(wait);
          if (daily.left() < batch.length) {
            console.log(`daily cap reached after ${sent} texts. Run again after midnight Pacific.`);
            return;
          }
          daily.take(batch.length); // a refused call may still count against Google's daily quota
        }
      }
      batch.forEach((j, i) => cache.add(j.key, vecs[i]!));
      sent += batch.length;
      console.log(`${repo}: +${batch.length} (${sent} sent this run, ${daily.left()} left today)`);
    }
  }
  console.log(`all texts for depth ${depth} are embedded (${total} queries); ${sent} sent this run`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/gemini/run.ts")) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
