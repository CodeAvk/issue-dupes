import { describe, expect, it } from "vitest";
import { GraphQL } from "../src/github/graphql.js";
import { issuesBetween, issuesQuery, MAX_BODY, neededRange } from "../src/collect/text.js";

const page = (issueCount: number, nodes: unknown[], endCursor: string | null = null) => ({
  data: { search: { issueCount, pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes }, rateLimit: { cost: 1, remaining: 4000, resetAt: "2026-12-10T00:00:00Z" } },
});
const node = (n: number, body: string | null = "b") => ({ number: n, createdAt: "2026-01-01T00:00:00Z", title: `t${n}`, body });

function gqlWith(handler: (q: string, after: string | null, first: number) => unknown) {
  const calls: string[] = [];
  const fetchImpl = (async (_u: string, init: RequestInit) => {
    const { variables } = JSON.parse(init.body as string) as { variables: { q: string; after: string | null; first: number } };
    calls.push(variables.q);
    return new Response(JSON.stringify(handler(variables.q, variables.after, variables.first)));
  }) as unknown as typeof fetch;
  return { gql: new GraphQL({ token: "t", fetchImpl, sleep: async () => {}, retries: 0 }), calls };
}

describe("neededRange", () => {
  it("runs from 365 days before the first query to the last", () => {
    const r = neededRange(["2026-03-01T00:00:00Z", "2026-01-01T00:00:00Z"]);
    expect(r.from.toISOString()).toBe("2025-01-01T00:00:00.000Z");
    expect(r.to.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(() => neededRange([])).toThrow();
  });
});

describe("issuesBetween", () => {
  it("searches issues only, follows pages, drops repeats and cuts long bodies", async () => {
    const { gql, calls } = gqlWith((_q, after) =>
      after === null ? page(3, [node(2, "x".repeat(MAX_BODY + 50)), node(1, null)], "c") : page(3, [node(2), node(3)]),
    );
    const r = await issuesBetween(gql, "a/b", new Date("2026-01-01T00:00:00Z"), new Date("2026-02-01T00:00:00Z"));
    expect(calls[0]).toBe(issuesQuery("a/b", new Date("2026-01-01T00:00:00Z"), new Date("2026-02-01T00:00:00Z")));
    expect(calls[0]).toContain("is:issue");
    expect(r.issues.map((i) => i.n)).toEqual([1, 2, 3]);
    expect(r.issues[1]!.body).toHaveLength(MAX_BODY);
    expect(r.issues[0]!.body).toBe("");
  });

  it("halves a range with more than 1,000 results", async () => {
    let k = 0;
    const { gql, calls } = gqlWith((q) => (q.endsWith("..2026-02-01T00:00:00Z") && q.includes("created:2026-01-01T00:00:00Z") ? page(2000, []) : page(1, [node(++k)])));
    const r = await issuesBetween(gql, "a/b", new Date("2026-01-01T00:00:00Z"), new Date("2026-02-01T00:00:00Z"));
    expect(calls).toHaveLength(3);
    expect(r.issues).toHaveLength(2);
  });

  it("asks for fewer issues when a page times out", async () => {
    const sizes: number[] = [];
    const { gql } = gqlWith((_q, _a, first) => {
      sizes.push(first);
      return first > 20 ? { errors: [{ message: "Something went wrong" }] } : page(1, [node(1)]);
    });
    await issuesBetween(gql, "a/b", new Date("2026-01-01T00:00:00Z"), new Date("2026-02-01T00:00:00Z"));
    expect(sizes).toEqual([100, 50, 20]);
  });
});
