/**
 * A small GitHub GraphQL client: POSTs a query with variables, retries transient server errors,
 * waits when the rate limit runs low, and stops at a hard request budget.
 * The token is read from GITHUB_TOKEN or .env and is never logged.
 */
import { existsSync, readFileSync } from "node:fs";

export const GRAPHQL_URL = "https://api.github.com/graphql";

export class GitHubError extends Error {
  constructor(readonly status: number, detail: string) {
    super(`GitHub GraphQL HTTP ${status}: ${detail}`);
  }
}

/** Thrown before a request that would exceed the budget, so a run stops cleanly. */
export class RequestBudgetError extends Error {}

export interface RateLimit {
  cost: number;
  remaining: number;
  resetAt: string;
}

export interface GraphQLOptions {
  token: string;
  maxRequests?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  retries?: number; // extra attempts on network errors, 502, 503, 504 and server timeouts
  minRemaining?: number; // wait for the reset when fewer points than this are left
}

const TRANSIENT = new Set([502, 503, 504]);
/** GitHub reports some server timeouts as HTTP 200 with this error message. */
const TRANSIENT_MESSAGE = /something went wrong|timeout/i;

export class GraphQL {
  requests = 0;
  pointsUsed = 0;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly opts: GraphQLOptions) {
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
  }

  /** Runs a query and returns its `data`. Errors in the response body are thrown. */
  async query<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const retries = this.opts.retries ?? 3;
    for (let attempt = 0; ; attempt++) {
      if (this.opts.maxRequests !== undefined && this.requests >= this.opts.maxRequests) {
        throw new RequestBudgetError(`request budget of ${this.opts.maxRequests} reached`);
      }
      this.requests++;
      let res: Response;
      try {
        res = await this.fetchImpl(GRAPHQL_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${this.opts.token}`,
            "Content-Type": "application/json",
            "User-Agent": "issue-dupes",
          },
          body: JSON.stringify({ query, variables }),
        });
      } catch (e) {
        // network failures ("fetch failed") are retried like 502s
        if (attempt < retries) {
          await this.sleep(2000 * 2 ** attempt);
          continue;
        }
        throw e;
      }
      if (TRANSIENT.has(res.status) && attempt < retries) {
        await this.sleep(2000 * 2 ** attempt);
        continue;
      }
      if (res.status >= 400) {
        const detail = (await res.text()).replace(/\s+/g, " ").slice(0, 300);
        throw new GitHubError(res.status, detail);
      }
      const body = (await res.json()) as { data?: T & { rateLimit?: RateLimit }; errors?: { message: string }[] };
      if (body.errors?.length) {
        if (body.errors.every((e) => TRANSIENT_MESSAGE.test(e.message)) && attempt < retries) {
          await this.sleep(2000 * 2 ** attempt);
          continue;
        }
        throw new GitHubError(res.status, body.errors.map((e) => e.message).join("; "));
      }
      if (!body.data) throw new GitHubError(res.status, "response has no data");
      const rl = body.data.rateLimit;
      if (rl) {
        this.pointsUsed += rl.cost;
        if (rl.remaining < (this.opts.minRemaining ?? 200)) {
          const wait = Math.max(0, Date.parse(rl.resetAt) - this.now()) + 5000;
          await this.sleep(wait);
        }
      }
      return body.data;
    }
  }
}

/** The GitHub token from GITHUB_TOKEN, or from a `GITHUB_TOKEN=...` line in a .env file. */
export function loadToken(envPaths = [".env"], env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.GITHUB_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  for (const envPath of envPaths) {
    if (!existsSync(envPath)) continue;
    for (const raw of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = raw.trim().match(/^GITHUB_TOKEN\s*=\s*["']?([^"'\s]+)["']?$/);
      if (m) return m[1]!;
    }
  }
  throw new Error("No GitHub token found. Set GITHUB_TOKEN or add it to .env");
}
