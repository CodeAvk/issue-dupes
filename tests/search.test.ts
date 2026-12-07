import { describe, expect, it } from "vitest";
import { GitHubError, GraphQL, loadToken, RequestBudgetError } from "../src/github/graphql.js";
import { duplicatesBetween, searchQuery } from "../src/collect/search.js";
import { parseCollectArgs, DEFAULT_REPOS } from "../src/collect/run.js";

type Handler = (q: string, after: string | null) => unknown;

function fakeFetch(handler: Handler, calls: string[] = []): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    const { variables } = JSON.parse(init.body as string) as { variables: { q: string; after: string | null } };
    calls.push(`${variables.q}|${variables.after}`);
    return new Response(JSON.stringify(handler(variables.q, variables.after)), { status: 200 });
  }) as unknown as typeof fetch;
}

const node = (number: number, stateReason = "DUPLICATE") => ({
  number,
  stateReason,
  createdAt: "2025-06-01T00:00:00Z",
  author: { login: "a", __typename: "User" },
  duplicateOf: { number: 1, createdAt: "2025-01-01T00:00:00Z", repository: { nameWithOwner: "acme/app" } },
  timelineItems: { nodes: [{ actor: { login: "m", __typename: "User" } }] },
});

const page = (issueCount: number, nodes: unknown[], endCursor: string | null = null) => ({
  data: {
    search: { issueCount, pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes },
    rateLimit: { cost: 1, remaining: 4000, resetAt: "2026-12-07T12:00:00Z" },
  },
});

const noSleep = async () => {};

describe("searchQuery", () => {
  it("builds a duplicate search over a creation range", () => {
    expect(searchQuery("acme/app", new Date("2025-01-01T00:00:00Z"), new Date("2025-02-01T00:00:00Z"))).toBe(
      "repo:acme/app is:issue reason:duplicate created:2025-01-01T00:00:00Z..2025-02-01T00:00:00Z",
    );
  });
});

describe("duplicatesBetween", () => {
  it("follows pages and skips results that are not duplicates", async () => {
    const gql = new GraphQL({
      token: "t",
      sleep: noSleep,
      fetchImpl: fakeFetch((_q, after) => (after === null ? page(3, [node(1), node(2, "NOT_PLANNED")], "c1") : page(3, [node(3), node(3)]))),
    });
    const r = await duplicatesBetween(gql, "acme/app", new Date("2025-01-01"), new Date("2025-12-01"));
    expect(r.issues.map((i) => i.number).sort()).toEqual([1, 3]);
    expect(r.notDuplicate).toBe(1);
    expect(r.incomplete).toEqual([]);
    expect(gql.pointsUsed).toBe(2);
  });

  it("splits a range holding more than 1,000 results", async () => {
    const calls: string[] = [];
    const from = "2025-01-01T00:00:00Z";
    const gql = new GraphQL({
      token: "t",
      sleep: noSleep,
      fetchImpl: fakeFetch((q) => (q.includes(`created:${from}..2025-12-01`) ? page(1500, []) : page(2, [node(calls.length)])), calls),
    });
    const r = await duplicatesBetween(gql, "acme/app", new Date(from), new Date("2025-12-01T00:00:00Z"));
    expect(calls).toHaveLength(3);
    expect(r.issues).toHaveLength(2);
  });

  it("asks again with fewer issues when a page keeps timing out", async () => {
    const sizes: number[] = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      const { variables } = JSON.parse(init.body as string) as { variables: { first: number } };
      sizes.push(variables.first);
      const body = variables.first > 5 ? { errors: [{ message: "Something went wrong while executing your query" }] } : page(1, [node(7)]);
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    const gql = new GraphQL({ token: "t", sleep: noSleep, fetchImpl, retries: 0 });
    const r = await duplicatesBetween(gql, "acme/app", new Date("2025-01-01"), new Date("2025-12-01"));
    expect(sizes).toEqual([50, 20, 5]);
    expect(r.issues.map((i) => i.number)).toEqual([7]);
  });

  it("reads an issue without duplicateOf when even one issue fails, and marks it", async () => {
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      const { query } = JSON.parse(init.body as string) as { query: string };
      const { duplicateOf: _d, ...bare } = node(9);
      const body = query.includes("duplicateOf") ? { errors: [{ message: "Something went wrong" }] } : page(1, [bare]);
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    const gql = new GraphQL({ token: "t", sleep: noSleep, fetchImpl, retries: 0 });
    const r = await duplicatesBetween(gql, "acme/app", new Date("2025-01-01"), new Date("2025-12-01"));
    expect(gql.requests).toBe(5);
    expect(r.issues).toEqual([expect.objectContaining({ number: 9, original: null, originalUnreadable: true })]);
  });

  it("does not hide other errors", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ errors: [{ message: "Could not resolve to a Repository" }] }))) as unknown as typeof fetch;
    const gql = new GraphQL({ token: "t", sleep: noSleep, fetchImpl, retries: 0 });
    await expect(duplicatesBetween(gql, "acme/app", new Date("2025-01-01"), new Date("2025-12-01"))).rejects.toThrow(/Could not resolve/);
    expect(gql.requests).toBe(1);
  });

  it("reports a minute that still holds more than 1,000", async () => {
    const gql = new GraphQL({ token: "t", sleep: noSleep, fetchImpl: fakeFetch(() => page(1200, [node(1)])) });
    const r = await duplicatesBetween(gql, "acme/app", new Date("2025-01-01T00:00:00Z"), new Date("2025-01-01T00:00:30Z"));
    expect(r.incomplete).toHaveLength(1);
    expect(r.issues).toHaveLength(1);
  });
});

describe("GraphQL", () => {
  it("retries a 502 and then succeeds", async () => {
    let n = 0;
    const fetchImpl = (async () => (++n === 1 ? new Response("bad", { status: 502 }) : new Response(JSON.stringify({ data: { ok: 1 } })))) as unknown as typeof fetch;
    const gql = new GraphQL({ token: "t", sleep: noSleep, fetchImpl });
    expect(await gql.query<{ ok: number }>("q")).toEqual({ ok: 1 });
    expect(gql.requests).toBe(2);
  });

  it("retries a server timeout reported inside a 200 response", async () => {
    let n = 0;
    const fetchImpl = (async () =>
      new Response(JSON.stringify(++n === 1 ? { errors: [{ message: "Something went wrong while executing your query" }] } : { data: { ok: 1 } }))) as unknown as typeof fetch;
    const gql = new GraphQL({ token: "t", sleep: noSleep, fetchImpl });
    expect(await gql.query<{ ok: number }>("q")).toEqual({ ok: 1 });
    expect(gql.requests).toBe(2);
  });

  it("retries a network failure", async () => {
    let n = 0;
    const fetchImpl = (async () => {
      if (++n === 1) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ data: { ok: 1 } }));
    }) as unknown as typeof fetch;
    const gql = new GraphQL({ token: "t", sleep: noSleep, fetchImpl });
    expect(await gql.query<{ ok: number }>("q")).toEqual({ ok: 1 });
  });

  it("throws GraphQL errors from the body", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ errors: [{ message: "nope" }] }))) as unknown as typeof fetch;
    await expect(new GraphQL({ token: "t", fetchImpl }).query("q")).rejects.toThrow(GitHubError);
  });

  it("stops at the request budget", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ data: {} }))) as unknown as typeof fetch;
    const gql = new GraphQL({ token: "t", fetchImpl, maxRequests: 1 });
    await gql.query("q");
    await expect(gql.query("q")).rejects.toThrow(RequestBudgetError);
  });

  it("waits for the reset when points run low", async () => {
    const waits: number[] = [];
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ data: { rateLimit: { cost: 1, remaining: 10, resetAt: "2026-12-07T12:01:00Z" } } }))) as unknown as typeof fetch;
    const gql = new GraphQL({ token: "t", fetchImpl, sleep: async (ms) => void waits.push(ms), now: () => Date.parse("2026-12-07T12:00:00Z") });
    await gql.query("q");
    expect(waits).toEqual([65_000]);
  });

  it("sends the token only in the Authorization header", async () => {
    let auth = "";
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      auth = (init.headers as Record<string, string>).Authorization!;
      expect(init.body as string).not.toContain("secret");
      return new Response(JSON.stringify({ data: {} }));
    }) as unknown as typeof fetch;
    await new GraphQL({ token: "secret", fetchImpl }).query("q");
    expect(auth).toBe("Bearer secret");
  });
});

describe("loadToken", () => {
  it("prefers GITHUB_TOKEN from the environment", () => {
    expect(loadToken([], { GITHUB_TOKEN: " abc " })).toBe("abc");
  });
  it("fails clearly when no token is found", () => {
    expect(() => loadToken(["does-not-exist.env"], {})).toThrow(/No GitHub token/);
  });
});

describe("parseCollectArgs", () => {
  const today = new Date("2026-12-07T00:00:00Z");
  it("uses the researched repositories and dates by default", () => {
    const a = parseCollectArgs([], today);
    expect(a.repos).toEqual(DEFAULT_REPOS);
    expect(a.from.toISOString()).toBe("2008-01-01T00:00:00.000Z");
    expect(a.to).toBe(today);
  });
  it("reads flags and rejects bad values", () => {
    expect(parseCollectArgs(["--repos", "a/b, c/d", "--max-requests", "5"], today)).toMatchObject({ repos: ["a/b", "c/d"], maxRequests: 5 });
    expect(() => parseCollectArgs(["--repos", "nope"], today)).toThrow(/not a repository/);
    expect(() => parseCollectArgs(["--from", "2027-01-01"], today)).toThrow(/before/);
    expect(() => parseCollectArgs(["--max-requests", "0"], today)).toThrow(/positive/);
  });
});
