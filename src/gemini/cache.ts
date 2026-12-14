/**
 * Embeddings stored on disk, one JSON line per text, so a text is embedded once and runs can
 * stop at the daily quota and resume the next day. A key is "q:<n>" for an issue embedded as a
 * query and "d:<n>" as a candidate, since gemini-embedding-001 uses different task types for
 * the two. Files live in git-ignored data/embeddings/<model>/<owner>__<name>.jsonl.
 *
 * A per-model counter, by Pacific date (Google's quota day), stops sending before the free
 * daily limit; it counts texts sent, including failed calls.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export class EmbeddingCache {
  private readonly vecs = new Map<string, number[]>();

  constructor(readonly file: string) {
    if (existsSync(file)) {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (!line) continue;
        const { k, v } = JSON.parse(line) as { k: string; v: number[] };
        this.vecs.set(k, v);
      }
    }
  }

  static for(model: string, repo: string): EmbeddingCache {
    return new EmbeddingCache(join("data", "embeddings", model, `${repo.replace("/", "__")}.jsonl`));
  }

  get(k: string): number[] | undefined {
    return this.vecs.get(k);
  }

  has(k: string): boolean {
    return this.vecs.has(k);
  }

  get size(): number {
    return this.vecs.size;
  }

  add(k: string, v: number[]): void {
    if (this.vecs.has(k)) return;
    this.vecs.set(k, v);
    mkdirSync(dirname(this.file), { recursive: true });
    appendFileSync(this.file, JSON.stringify({ k, v }) + "\n");
  }
}

export function pacificDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
}

/** Free-tier limit measured 2026-12-08 is 1,000 a day; the key is shared, so stop below it. */
export const DEFAULT_DAILY_TEXTS = 900;

export class DailyTexts {
  constructor(private readonly file: string, private readonly cap = DEFAULT_DAILY_TEXTS, private readonly now = () => new Date()) {}

  used(): number {
    if (!existsSync(this.file)) return 0;
    const saved = JSON.parse(readFileSync(this.file, "utf8")) as { date: string; texts: number };
    return saved.date === pacificDate(this.now()) ? saved.texts : 0;
  }

  left(): number {
    return Math.max(0, this.cap - this.used());
  }

  /** Records `n` texts before they are sent; throws if that would pass the cap. */
  take(n: number): void {
    const used = this.used();
    if (used + n > this.cap) throw new Error(`daily cap of ${this.cap} texts would be passed (${used} used on ${pacificDate(this.now())} Pacific)`);
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ date: pacificDate(this.now()), texts: used + n }));
  }
}
