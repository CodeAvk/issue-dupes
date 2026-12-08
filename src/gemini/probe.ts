/**
 * npm run probe-limits -- --model gemini-embedding-001 [--batches 40] [--words 250] [--dims 768] [--every 0]
 *
 * With --every S, a batch starts every S seconds, to stay under a per-minute limit and find a
 * per-day one.
 * Measures free-tier embedding limits by sending full batches of synthetic text until Google
 * answers 429, then records what the answer says (quota id, limit, retry delay). The text is
 * made-up words, never issue text. Writes data/limits/<model>-<time>.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { embedBatch, GeminiError, loadGeminiKey, MAX_BATCH, MODELS, type QuotaViolation } from "./embed.js";

const WORDS = ["editor", "crash", "save", "file", "window", "terminal", "error", "build", "install", "update",
  "network", "timeout", "memory", "layout", "theme", "keyboard", "search", "extension", "debug", "test",
  "python", "path", "permission", "cursor", "scroll", "render", "font", "plugin", "sync", "cache"];

/** Deterministic made-up texts of `words` words each, all different. */
export function syntheticTexts(n: number, words: number, seed = 1): string[] {
  let x = seed >>> 0 || 1;
  const next = () => {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    return x;
  };
  return Array.from({ length: n }, (_, i) => {
    const w = Array.from({ length: words }, () => WORDS[next() % WORDS.length]!);
    return `report ${seed}-${i}: ${w.join(" ")}`;
  });
}

export interface ProbeStep {
  batch: number;
  ms: number; // since the probe started
  status: number;
}

export interface ProbeResult {
  batchesOk: number;
  textsOk: number;
  seconds: number;
  steps: ProbeStep[];
  stoppedBy: "limit" | "error" | "max_batches";
  error: { status: number; message: string; violations: QuotaViolation[]; retryDelay: string | null } | null;
}

/** Sends batches one after another until `maxBatches` or the first error. */
export async function runProbe(
  send: (texts: string[]) => Promise<unknown>,
  opts: { maxBatches: number; words: number; everySeconds?: number; now?: () => number; sleep?: (ms: number) => Promise<void> },
): Promise<ProbeResult> {
  const now = opts.now ?? Date.now;
  const start = now();
  const steps: ProbeStep[] = [];
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let b = 0; b < opts.maxBatches; b++) {
    const due = start + b * (opts.everySeconds ?? 0) * 1000;
    if (now() < due) await sleep(due - now());
    try {
      await send(syntheticTexts(MAX_BATCH, opts.words, b + 1));
      steps.push({ batch: b, ms: now() - start, status: 200 });
    } catch (e) {
      if (!(e instanceof GeminiError)) throw e;
      steps.push({ batch: b, ms: now() - start, status: e.status });
      const ok = steps.filter((s) => s.status === 200).length;
      return {
        batchesOk: ok,
        textsOk: ok * MAX_BATCH,
        seconds: (now() - start) / 1000,
        steps,
        stoppedBy: e.status === 429 ? "limit" : "error",
        error: { status: e.status, message: e.message, violations: e.violations, retryDelay: e.retryDelay },
      };
    }
  }
  return {
    batchesOk: steps.length,
    textsOk: steps.length * MAX_BATCH,
    seconds: (now() - start) / 1000,
    steps,
    stoppedBy: "max_batches",
    error: null,
  };
}

export function parseProbeArgs(argv: string[]) {
  const get = (f: string) => {
    const i = argv.indexOf(f);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const model = get("--model") ?? MODELS[0];
  if (!(MODELS as readonly string[]).includes(model)) throw new Error(`model must be one of ${MODELS.join(", ")}`);
  const num = (f: string, d: number) => {
    const v = Number(get(f) ?? d);
    if (!Number.isInteger(v) || v < 1) throw new Error(`${f} must be a positive integer`);
    return v;
  };
  const every = Number(get("--every") ?? 0);
  if (!Number.isFinite(every) || every < 0) throw new Error("--every must be 0 or more seconds");
  return { model, maxBatches: num("--batches", 40), words: num("--words", 250), dims: num("--dims", 768), everySeconds: every };
}

async function main() {
  const args = parseProbeArgs(process.argv.slice(2));
  const apiKey = loadGeminiKey();
  const result = await runProbe((texts) => embedBatch(texts, { apiKey, model: args.model, dimensions: args.dims }), args);
  const dir = join("data", "limits");
  mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const file = join(dir, `${args.model}-${at.replace(/[:.]/g, "-")}.json`);
  writeFileSync(file, JSON.stringify({ at, ...args, ...result }, null, 1) + "\n");
  console.log(`${args.model}: ${result.batchesOk} batches (${result.textsOk} texts of ${args.words} words) in ${result.seconds.toFixed(1)} s; stopped by ${result.stoppedBy}`);
  if (result.error) {
    console.log(`  HTTP ${result.error.status}, retry after ${result.error.retryDelay ?? "?"}: ${result.error.message.slice(0, 200)}`);
    for (const v of result.error.violations) console.log(`  quota ${v.quotaId} (${v.quotaMetric}) = ${v.quotaValue ?? "?"} ${JSON.stringify(v.quotaDimensions ?? {})}`);
  }
  console.log(`  saved ${file}`);
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/gemini/probe.ts")) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
