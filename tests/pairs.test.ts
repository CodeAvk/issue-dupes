import { describe, expect, it } from "vitest";
import { floodMembers, parseIssue, REASONS, toPairs, type RawIssue } from "../src/collect/pairs.js";

const REPO = "acme/app";
const user = (login: string) => ({ login, bot: false });

function issue(number: number, createdAt: string, over: Partial<RawIssue> = {}): RawIssue {
  return {
    number,
    createdAt,
    author: user(`u${number}`),
    closer: user("maintainer"),
    original: { number: 1, createdAt: "2025-01-01T00:00:00Z", repo: REPO },
    ...over,
  };
}

describe("parseIssue", () => {
  it("reads author, closer and original, and marks bots", () => {
    const raw = parseIssue({
      number: 10,
      createdAt: "2025-03-01T00:00:00Z",
      author: { login: "renovate[bot]", __typename: "Bot" },
      duplicateOf: { number: 4, createdAt: "2025-02-01T00:00:00Z", repository: { nameWithOwner: REPO } },
      timelineItems: { nodes: [{ actor: { login: "alice", __typename: "User" } }] },
    });
    expect(raw).toEqual({
      number: 10,
      createdAt: "2025-03-01T00:00:00Z",
      author: { login: "renovate[bot]", bot: true },
      closer: { login: "alice", bot: false },
      original: { number: 4, createdAt: "2025-02-01T00:00:00Z", repo: REPO },
    });
  });

  it("treats known automation accounts typed as users as bots", () => {
    const raw = parseIssue({
      number: 3,
      createdAt: "2025-03-01T00:00:00Z",
      author: { login: "gopherbot", __typename: "User" },
      duplicateOf: null,
      timelineItems: { nodes: [{ actor: { login: "RustBot", __typename: "User" } }] },
    });
    expect(raw.author?.bot).toBe(true);
    expect(raw.closer?.bot).toBe(true);
  });

  it("handles a deleted author, no close event and no original", () => {
    const raw = parseIssue({ number: 3, createdAt: "2025-03-01T00:00:00Z", author: null, duplicateOf: null });
    expect(raw.author).toBeNull();
    expect(raw.closer).toBeNull();
    expect(raw.original).toBeNull();
  });

  it("treats a [bot] login as a bot even without the Bot type", () => {
    const raw = parseIssue({
      number: 3,
      createdAt: "2025-03-01T00:00:00Z",
      author: { login: "helper[bot]", __typename: "User" },
      duplicateOf: null,
    });
    expect(raw.author?.bot).toBe(true);
  });
});

describe("toPairs", () => {
  it("keeps a clean pair with ids and dates only", () => {
    const r = toPairs(REPO, [issue(5, "2025-02-01T00:00:00Z")]);
    expect(r.pairs).toEqual([
      {
        repo: REPO,
        duplicate: 5,
        original: 1,
        duplicateCreatedAt: "2025-02-01T00:00:00Z",
        originalCreatedAt: "2025-01-01T00:00:00Z",
      },
    ]);
    expect(Object.keys(r.pairs[0]!)).not.toContain("author");
  });

  it("counts each issue once, under the first rule it breaks", () => {
    const issues = [
      issue(2, "2025-02-01T00:00:00Z", { original: null }),
      issue(3, "2025-02-01T00:00:00Z", { original: { number: 9, createdAt: "2025-01-01T00:00:00Z", repo: "other/x" } }),
      issue(4, "2025-02-01T00:00:00Z", { original: { number: 9, createdAt: "2025-03-01T00:00:00Z", repo: REPO } }),
      // bot author and bot closer: counted as bot_author only
      issue(6, "2025-02-01T00:00:00Z", { author: { login: "x[bot]", bot: true }, closer: { login: "y", bot: true } }),
      issue(7, "2025-02-01T00:00:00Z", { closer: { login: "github-actions", bot: true } }),
      issue(8, "2025-02-01T00:00:00Z"),
    ];
    const r = toPairs(REPO, issues);
    expect(r.read).toBe(6);
    expect(r.excluded).toEqual({
      original_unreadable: 0,
      no_original: 1,
      other_repo: 1,
      original_not_older: 1,
      bot_author: 1,
      bot_closer: 1,
      flood: 0,
      repeat_author_original: 0,
    });
    expect(r.pairs.map((p) => p.duplicate)).toEqual([8]);
    expect(r.read).toBe(r.pairs.length + REASONS.reduce((s, k) => s + r.excluded[k], 0));
  });

  it("counts an unreadable original separately", () => {
    const r = toPairs(REPO, [issue(5, "2025-02-01T00:00:00Z", { original: null, originalUnreadable: true })]);
    expect(r.excluded.original_unreadable).toBe(1);
    expect(r.excluded.no_original).toBe(0);
  });

  it("drops an original opened at the same moment as the duplicate", () => {
    const r = toPairs(REPO, [issue(5, "2025-01-01T00:00:00Z")]);
    expect(r.excluded.original_not_older).toBe(1);
  });

  it("matches the repository name without regard to case", () => {
    const r = toPairs("Acme/App", [issue(5, "2025-02-01T00:00:00Z")]);
    expect(r.pairs).toHaveLength(1);
  });

  it("keeps only the first pair of one author with one original", () => {
    const a = user("alice");
    const r = toPairs(REPO, [
      issue(20, "2025-05-01T00:00:00Z", { author: a }),
      issue(10, "2025-02-01T00:00:00Z", { author: a }),
      issue(30, "2025-06-01T00:00:00Z", { author: a, original: { number: 2, createdAt: "2025-01-01T00:00:00Z", repo: REPO } }),
    ]);
    expect(r.pairs.map((p) => p.duplicate)).toEqual([10, 30]);
    expect(r.excluded.repeat_author_original).toBe(1);
  });

  it("does not treat deleted authors as one person", () => {
    const r = toPairs(REPO, [issue(10, "2025-02-01T00:00:00Z", { author: null }), issue(11, "2025-02-02T00:00:00Z", { author: null })]);
    expect(r.pairs).toHaveLength(2);
  });

  it("reads an issue listed twice only once", () => {
    const r = toPairs(REPO, [issue(5, "2025-02-01T00:00:00Z"), issue(5, "2025-02-01T00:00:00Z")]);
    expect(r.read).toBe(1);
  });

  it("drops a flood except its first issue", () => {
    const a = user("spammer");
    const flood = [0, 1, 2, 3, 4, 5].map((m) =>
      issue(100 + m, `2026-12-05T07:4${m}:00Z`, {
        author: a,
        original: { number: 50 + m, createdAt: "2025-01-01T00:00:00Z", repo: REPO },
      }),
    );
    const r = toPairs(REPO, flood);
    expect(r.pairs.map((p) => p.duplicate)).toEqual([100]);
    expect(r.excluded.flood).toBe(5);
    expect(r.floodAuthors).toBe(1);
  });
});

describe("floodMembers", () => {
  const rule = { minIssues: 3, hours: 24 };
  const by = (login: string, n: number, at: string) => issue(n, at, { author: user(login) });

  it("ignores authors below the threshold or spread over time", () => {
    const r = floodMembers(
      [by("a", 1, "2025-01-01T00:00:00Z"), by("a", 2, "2025-01-01T01:00:00Z"), by("b", 3, "2025-01-01T00:00:00Z"),
        by("b", 4, "2025-01-03T00:00:00Z"), by("b", 5, "2025-01-05T00:00:00Z")],
      rule,
    );
    expect([...r.drop]).toEqual([]);
    expect(r.authors).toBe(0);
  });

  it("keeps the first of each separate burst", () => {
    const r = floodMembers(
      [
        by("a", 1, "2025-01-01T00:00:00Z"), by("a", 2, "2025-01-01T01:00:00Z"), by("a", 3, "2025-01-01T02:00:00Z"),
        by("a", 4, "2025-03-01T00:00:00Z"), by("a", 5, "2025-03-01T01:00:00Z"), by("a", 6, "2025-03-01T02:00:00Z"),
        by("a", 7, "2025-06-01T00:00:00Z"),
      ],
      rule,
    );
    expect([...r.drop].sort((x, y) => x - y)).toEqual([2, 3, 5, 6]);
    expect(r.authors).toBe(1);
  });

  it("counts the 24-hour edge as inside the burst", () => {
    const r = floodMembers(
      [by("a", 1, "2025-01-01T00:00:00Z"), by("a", 2, "2025-01-01T12:00:00Z"), by("a", 3, "2025-01-02T00:00:00Z")],
      rule,
    );
    expect([...r.drop].sort()).toEqual([2, 3]);
  });
});
