import { afterEach, describe, expect, test } from "bun:test";
import { MAX_PAGES, SEARCH_CAP, WATERMARK_MARGIN_MS } from "./census";
import {
  githubCensus,
  indexRepoCensus,
  probeMoved,
  readCensusGroup,
  readRepoCensus,
  scan,
} from "./github";
import { observeTraffic, type ForgeRequest } from "./traffic";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  observeTraffic(null);
});

/** Collects what the HTTP path recorded, in order. */
function watchTraffic(): ForgeRequest[] {
  const seen: ForgeRequest[] = [];
  observeTraffic({ recordRequest: (request) => void seen.push(request) });
  return seen;
}

interface PageSpec {
  nodes?: number;
  hasNextPage?: boolean;
  endCursor?: string | null;
  issueCount?: number;
  remaining?: number;
}

let nodeSeq = 0;

function stubFetch(page: (call: number) => PageSpec | Response): () => number {
  let calls = 0;
  globalThis.fetch = (async () => {
    const spec = page(calls++);
    if (spec instanceof Response) return spec;
    const {
      nodes = 1,
      hasNextPage = false,
      endCursor = "cursor",
      issueCount = nodes,
      remaining = 4999,
    } = spec;
    return new Response(
      JSON.stringify({
        data: {
          rateLimit: { cost: 1, remaining },
          viewer: { login: "ermand" },
          search: {
            issueCount,
            pageInfo: { hasNextPage, endCursor },
            nodes: Array.from({ length: nodes }, () => ({
              id: `PR_${nodeSeq++}`,
              number: 1,
              title: "t",
              url: "https://github.com/o/r/pull/1",
              isDraft: false,
              createdAt: "2026-01-01T00:00:00Z",
              updatedAt: "2026-01-01T00:00:00Z",
              headRefOid: "0".repeat(40),
              baseRefName: "main",
              mergeable: "MERGEABLE",
              reviewDecision: "REVIEW_REQUIRED",
              author: { login: "a" },
              repository: { nameWithOwner: "o/r" },
              viewerDidAuthor: false,
              viewerLatestReview: null,
              viewerLatestReviewRequest: null,
              latestOpinionatedReviews: { nodes: [] },
              stack: null,
              stackEntry: null,
              commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
            })),
          },
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  return () => calls;
}

describe("paging", () => {
  test("a null cursor ends the loop instead of refetching page one forever", async () => {
    // hasNextPage true with endCursor null would send `after` back to null.
    const calls = stubFetch(() => ({ hasNextPage: true, endCursor: null }));
    await scan(["o/r"], "token");
    // Two filters, one request each — not ten each.
    expect(calls()).toBe(2);
  });

  test("hitting the page cap is reported as a failure, not silently clipped", async () => {
    stubFetch(() => ({ nodes: 100, hasNextPage: true, endCursor: "c", issueCount: 5000 }));
    const result = await scan(["o/r"], "token");
    expect(result.failures).toHaveLength(2);
    for (const failure of result.failures) expect(failure).toInclude("truncated");
    expect(result.failures[0]).toInclude("5000");
  });

  test("a complete scan reports no failures", async () => {
    stubFetch(() => ({ nodes: 2, hasNextPage: false }));
    const result = await scan(["o/r"], "token");
    expect(result.failures).toEqual([]);
  });
});

describe("rate limit accounting", () => {
  test("keeps the smallest remaining, including zero", async () => {
    // `||` would discard the zero — the one value that matters.
    let call = 0;
    stubFetch(() => ({ remaining: call++ === 0 ? 4321 : 0 }));
    const result = await scan(["o/r"], "token");
    expect(result.remaining).toBe(0);
  });
});

describe("failure handling", () => {
  test("a 502 HTML body is reported as a budget failure, not a parse crash", async () => {
    stubFetch(() => new Response("<html>502</html>", { status: 502 }));
    await expect(scan(["o/r"], "token")).rejects.toThrow(/execution budget/);
  });

  test("HTTP 200 carrying errors[] does not render as success", async () => {
    stubFetch(
      () =>
        new Response(
          JSON.stringify({ data: null, errors: [{ type: "RESOURCE_LIMITS_EXCEEDED" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    await expect(scan(["o/r"], "token")).rejects.toThrow(/RESOURCE_LIMITS_EXCEEDED/);
  });

  test("one filter failing still returns the other half, marked incomplete", async () => {
    // A 401 rather than a 502: since ticket 0030 a 502 means "ask for less" and
    // the walk halves its page and succeeds, which is the point of that class.
    // A dead credential is the failure that stays failed.
    let call = 0;
    stubFetch(() =>
      call++ === 0
        ? new Response(JSON.stringify({ message: "Bad credentials" }), {
            status: 401,
            headers: { "content-type": "application/json" },
          })
        : { nodes: 3 },
    );
    const result = await scan(["o/r"], "token");
    expect(result.prs).toHaveLength(3);
    expect(result.failures).toHaveLength(1);
  });

  test("a 502 is answered with a smaller page, not a failure", async () => {
    // Measured in ticket 0023: the identical query 502'd four times 60s apart,
    // and `first: 100 → 25` returned 200 in 5.88s. So the class asks for less.
    // Driven through the census walk because it is sequential — the scan runs its
    // two filters in parallel and their page sizes interleave.
    const sizes: unknown[] = [];
    let call = 0;
    globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
      const sent = JSON.parse(init.body) as { variables: { first?: number } };
      sizes.push(sent.variables.first);
      if (call++ < 2) return new Response("<html>502</html>", { status: 502 });
      return new Response(
        JSON.stringify({
          data: {
            rateLimit: { cost: 1, remaining: 4999 },
            repository: {
              pullRequests: {
                totalCount: 1,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [censusNode({ number: 1 })],
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const census = await readRepoCensus("o/r", "token", null);

    expect(census.failed).toBeNull();
    expect(census.prs).toHaveLength(1);
    // 100, halved to 50, halved to 25 — and never below it, because below 25 the
    // page is not what is too big.
    expect(sizes).toEqual([100, 50, 25]);
  });

  test("control characters in a server error message are stripped", async () => {
    // The message reaches the terminal; a newline in it breaks the viewport.
    stubFetch(
      () =>
        new Response(
          JSON.stringify({ errors: [{ message: "bad\n\u001b]52;c;evil\u0007thing" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    await expect(scan(["o/r"], "token")).rejects.toThrow();
    let call = 0;
    stubFetch(() =>
      call++ === 0
        ? new Response(JSON.stringify({ errors: [{ message: "bad\nnewline" }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        : { nodes: 1 },
    );
    const result = await scan(["o/r"], "token");
    expect(result.failures[0]).not.toInclude("\n");
  });
});

describe("the union", () => {
  test("a PR matching both filters appears once", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: {
            rateLimit: { cost: 1, remaining: 10 },
            viewer: { login: "ermand" },
            search: {
              issueCount: 1,
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [
                {
                  id: "SAME_ID",
                  number: 1,
                  title: "t",
                  url: "https://github.com/o/r/pull/1",
                  isDraft: false,
                  createdAt: "2026-01-01T00:00:00Z",
                  updatedAt: "2026-01-01T00:00:00Z",
                  headRefOid: "0".repeat(40),
                  baseRefName: "main",
                  mergeable: "MERGEABLE",
                  reviewDecision: "REVIEW_REQUIRED",
                  author: { login: "a" },
                  repository: { nameWithOwner: "o/r" },
                  viewerDidAuthor: false,
                  viewerLatestReview: null,
                  viewerLatestReviewRequest: null,
                  latestOpinionatedReviews: { nodes: [] },
                  stack: null,
                  stackEntry: null,
                  commits: {
                    nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }],
                  },
                },
              ],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    const result = await scan(["o/r"], "token");
    expect(result.prs).toHaveLength(1);
  });
});

/** A census node with every field the mapper reads, overridable per test. */
function censusNode(over: Record<string, unknown> = {}) {
  return {
    number: 1,
    title: "t",
    url: "https://github.com/o/r/pull/1",
    state: "OPEN",
    isDraft: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    mergedAt: null,
    closedAt: null,
    additions: 3,
    deletions: 1,
    changedFiles: 2,
    author: { login: "a" },
    mergedBy: null,
    reviews: { nodes: [] },
    ...over,
  };
}

interface CensusPageSpec {
  nodes?: unknown[];
  hasNextPage?: boolean;
  endCursor?: string | null;
}

function stubCensus(page: (call: number) => CensusPageSpec | Response): () => number {
  let calls = 0;
  globalThis.fetch = (async () => {
    const spec = page(calls++);
    if (spec instanceof Response) return spec;
    const { nodes = [censusNode()], hasNextPage = false, endCursor = "cursor" } = spec;
    return new Response(
      JSON.stringify({
        data: {
          rateLimit: { cost: 1, remaining: 4999 },
          repository: {
            pullRequests: {
              totalCount: nodes.length,
              pageInfo: { hasNextPage, endCursor },
              nodes,
            },
          },
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  return () => calls;
}

describe("census paging", () => {
  test("pages are stitched in the order the connection returned them", async () => {
    const pages = [[1, 2], [3], [4, 5]];
    const calls = stubCensus((call) => ({
      nodes: (pages[call] ?? []).map((number) => censusNode({ number })),
      hasNextPage: call < pages.length - 1,
      endCursor: `c${call}`,
    }));
    const census = await readRepoCensus("o/r", "token", null);
    expect(calls()).toBe(3);
    expect(census.prs.map((pr) => pr.number)).toEqual([1, 2, 3, 4, 5]);
    expect(census.failed).toBeNull();
    expect(census.truncated).toBe(false);
    expect(census.reviewPrecision).toBe("exact");
  });

  test("a null cursor ends the walk instead of refetching page one forever", async () => {
    const calls = stubCensus(() => ({ hasNextPage: true, endCursor: null }));
    const census = await readRepoCensus("o/r", "token", null);
    expect(calls()).toBe(1);
    expect(census.truncated).toBe(false);
  });

  test("the page ceiling is reported as truncation, never as a whole history", async () => {
    const calls = stubCensus((call) => ({
      nodes: [censusNode({ number: call + 1 })],
      hasNextPage: true,
      endCursor: `c${call}`,
    }));
    const census = await readRepoCensus("o/r", "token", null);
    expect(calls()).toBe(MAX_PAGES);
    expect(census.prs).toHaveLength(MAX_PAGES);
    expect(census.truncated).toBe(true);
    // Truncation is not a failure: the rows fetched are real.
    expect(census.failed).toBeNull();
  });
});

/** The incremental read: one `search`, the same node shape, paged the same way. */
function stubSearch(page: (call: number) => SearchCensusSpec | Response): () => string[] {
  const queries: string[] = [];
  let calls = 0;
  globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
    const sent = JSON.parse(init.body) as { variables: { q?: string } };
    if (sent.variables.q !== undefined) queries.push(sent.variables.q);
    const spec = page(calls++);
    if (spec instanceof Response) return spec;
    const {
      nodes = [censusNode()],
      issueCount = nodes.length,
      hasNextPage = false,
      endCursor = "cursor",
    } = spec;
    return new Response(
      JSON.stringify({
        data: {
          rateLimit: { cost: 1, remaining: 4999 },
          search: { issueCount, pageInfo: { hasNextPage, endCursor }, nodes },
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  return () => queries;
}

interface SearchCensusSpec {
  nodes?: unknown[];
  issueCount?: number;
  hasNextPage?: boolean;
  endCursor?: string | null;
}

describe("the grouped census", () => {
  const node = (repo: string, number: number) => ({ ...censusNode({ number }), repository: { nameWithOwner: repo } });

  test("one search keeps every project's own floor", async () => {
    // One shared floor would have to be the oldest, re-reading everything the
    // newer projects already stored since then.
    const queries = stubSearch(() => ({ nodes: [node("o/b", 4)] }));

    const read = await readCensusGroup(
      [
        { repo: "o/a", since: "2026-04-01T02:00:00+02:00" },
        { repo: "o/b", since: "2026-05-01T00:00:00Z" },
      ],
      "token",
    );

    expect(queries()).toEqual([
      "is:pr ((repo:o/a updated:>=2026-04-01T00:00:00.000Z) OR (repo:o/b updated:>=2026-05-01T00:00:00.000Z))",
    ]);
    expect(read?.map((c) => [c.repo, c.scope, c.prs.map((pr) => pr.number)])).toEqual([
      ["o/a", "incremental", []],
      ["o/b", "incremental", [4]],
    ]);
  });

  test("past the search cap it answers nothing rather than a prefix", async () => {
    stubSearch(() => ({ nodes: [node("o/a", 1)], issueCount: SEARCH_CAP + 1 }));
    const read = await readCensusGroup(
      [
        { repo: "o/a", since: "2026-04-01T00:00:00Z" },
        { repo: "o/b", since: "2026-04-01T00:00:00Z" },
      ],
      "token",
    );
    expect(read).toBeNull();
  });

  test("a transport failure fails every member and keeps none of the rows", async () => {
    stubSearch(() => new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 }));
    const read = await readCensusGroup(
      [
        { repo: "o/a", since: "2026-04-01T00:00:00Z" },
        { repo: "o/b", since: "2026-04-01T00:00:00Z" },
      ],
      "token",
    );
    expect(read?.map((c) => [c.repo, c.failed !== null, c.prs.length])).toEqual([
      ["o/a", true, 0],
      ["o/b", true, 0],
    ]);
  });
});

describe("the incremental census", () => {
  test("a watermark becomes one search, not a walk", async () => {
    // Measured live: 170 pull requests with 228 review acts at cost 1, against
    // 27 points for the walk of the same project.
    const queries = stubSearch(() => ({
      nodes: [censusNode({ number: 9 }), censusNode({ number: 8 })],
    }));

    const census = await readRepoCensus("o/r", "token", "2026-04-01T00:00:00Z");

    expect(queries()).toEqual(["repo:o/r is:pr updated:>=2026-04-01T00:00:00.000Z"]);
    expect(census.prs.map((pr) => pr.number)).toEqual([9, 8]);
    // The store must merge this, never replace: the search was never asked
    // about the pull requests that did not move.
    expect(census.scope).toBe("incremental");
    expect(census.failed).toBeNull();
  });

  test("an offset-bearing watermark reaches the qualifier as its instant", async () => {
    // 02:00+02:00 is midnight UTC. Sent verbatim it would ask for two hours of
    // the wrong day, and it is interpolated into a search query, so it is
    // canonicalised before it goes anywhere near one.
    const queries = stubSearch(() => ({}));
    await readRepoCensus("o/r", "token", "2026-04-01T02:00:00+02:00");
    expect(queries()).toEqual(["repo:o/r is:pr updated:>=2026-04-01T00:00:00.000Z"]);
  });

  test("the trusted-through instant sits behind the walk's start", async () => {
    // Two margins in one value: the walk's own duration, and the six seconds of
    // review-burst lag measured in ticket 0024.
    stubSearch(() => ({}));
    const before = Date.now();
    const census = await readRepoCensus("o/r", "token", "2026-04-01T00:00:00Z");
    const through = new Date(census.through!).getTime();
    expect(before - through).toBeGreaterThanOrEqual(WATERMARK_MARGIN_MS);
    expect(before - through).toBeLessThan(WATERMARK_MARGIN_MS + 60_000);
  });

  test("pages the search until the cursor stops", async () => {
    stubSearch((call) => ({
      nodes: [censusNode({ number: call + 1 })],
      issueCount: 3,
      hasNextPage: call < 2,
      endCursor: `c${call}`,
    }));
    const census = await readRepoCensus("o/r", "token", "2026-04-01T00:00:00Z");
    expect(census.prs.map((pr) => pr.number)).toEqual([1, 2, 3]);
    expect(census.scope).toBe("incremental");
  });

  test("a project past the search cap is walked whole instead", async () => {
    // `search` refuses to page past 1000 results, so above it the tail is
    // unreachable — and a prefix merged as a delta would look complete. Detected
    // on the first page, before any of it is believed.
    let searched = 0;
    let walked = 0;
    globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
      const sent = JSON.parse(init.body) as { variables: { q?: string } };
      if (sent.variables.q !== undefined) {
        searched++;
        return new Response(
          JSON.stringify({
            data: {
              rateLimit: { cost: 1, remaining: 4999 },
              search: {
                issueCount: 1001,
                pageInfo: { hasNextPage: true, endCursor: "c" },
                nodes: [censusNode({ number: 1 })],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      walked++;
      return new Response(
        JSON.stringify({
          data: {
            rateLimit: { cost: 1, remaining: 4999 },
            repository: {
              pullRequests: {
                totalCount: 2,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [censusNode({ number: 2 }), censusNode({ number: 1 })],
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const census = await readRepoCensus("o/r", "token", "2026-04-01T00:00:00Z");

    expect(searched).toBe(1);
    expect(walked).toBe(1);
    // Full, so the store replaces — which is the only way the project ever
    // sheds a pull request that has gone.
    expect(census.scope).toBe("full");
    expect(census.prs.map((pr) => pr.number)).toEqual([2, 1]);
  });

  test("a null watermark walks the whole project and keeps every row", async () => {
    // No `updatedAt` cut any more: the walk is either whole or it is a search.
    stubCensus(() => ({
      nodes: [
        censusNode({ number: 2, updatedAt: "2026-05-01T00:00:00Z" }),
        censusNode({ number: 1, updatedAt: "2019-01-01T00:00:00Z" }),
      ],
    }));
    const census = await readRepoCensus("o/r", "token", null);
    expect(census.prs).toHaveLength(2);
    expect(census.scope).toBe("full");
    expect(census.through).not.toBeNull();
  });

  test("a truncated walk earns no watermark", async () => {
    // A prefix that advanced the floor would turn its own gap into history
    // nobody ever reads again.
    stubCensus((call) => ({
      nodes: [censusNode({ number: call + 1 })],
      hasNextPage: true,
      endCursor: `c${call}`,
    }));
    const census = await readRepoCensus("o/r", "token", null);
    expect(census.truncated).toBe(true);
    expect(census.through).toBeNull();
  });

  test("a failed read trusts nothing", async () => {
    stubSearch(() => new Response("<html>502</html>", { status: 502 }));
    const census = await readRepoCensus("o/r", "token", "2026-04-01T00:00:00Z");
    expect(census.failed).toInclude("execution budget");
    expect(census.through).toBeNull();
    expect(census.prs).toEqual([]);
  });
});

describe("census failure handling", () => {
  test("a GraphQL errors[] payload fails the repo instead of throwing", async () => {
    stubCensus(
      () =>
        new Response(
          JSON.stringify({ data: null, errors: [{ type: "RATE_LIMITED" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    const census = await readRepoCensus("o/r", "token", null);
    expect(census.failed).toInclude("RATE_LIMITED");
    expect(census.prs).toEqual([]);
    expect(census.reviews).toEqual([]);
    expect(census.truncated).toBe(false);
  });

  test("a null repository is a failure, not an empty repo", async () => {
    // HTTP 200 with `repository: null` — renamed, private or deleted.
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ data: { rateLimit: { cost: 1, remaining: 4999 }, repository: null } }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    const census = await readRepoCensus("o/r", "token", null);
    expect(census.failed).toInclude("no repository");
    expect(census.failed).toInclude("o/r");
    expect(census.prs).toEqual([]);
  });

  test("a mid-walk failure discards the pages already fetched", async () => {
    // A prefix dressed as a whole history would be written over real rows.
    stubCensus((call) =>
      call === 0
        ? { nodes: [censusNode({ number: 1 })], hasNextPage: true, endCursor: "c" }
        : new Response("<html>502</html>", { status: 502 }),
    );
    const census = await readRepoCensus("o/r", "token", null);
    expect(census.prs).toEqual([]);
    expect(census.failed).toInclude("execution budget");
  });

  test("control characters in a census failure are stripped", async () => {
    stubCensus(
      () =>
        new Response(JSON.stringify({ errors: [{ message: "bad\nthing\u0007" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const census = await readRepoCensus("o/r", "token", null);
    expect(census.failed).not.toInclude("\n");
    expect(census.failed).not.toInclude("\u0007");
  });

  test("an aborted signal stops the walk without a request", async () => {
    const calls = stubCensus(() => ({}));
    const census = await readRepoCensus("o/r", "token", null, AbortSignal.abort());
    expect(calls()).toBe(0);
    expect(census.prs).toEqual([]);
    expect(census.failed).not.toBeNull();
  });

  test("a repo that is not owner/name is refused before any spawn or request", async () => {
    const saved = { github: process.env.GITHUB_TOKEN, gh: process.env.GH_TOKEN };
    delete process.env.GITHUB_TOKEN;
    delete process.env.GH_TOKEN;
    const calls = stubCensus(() => ({}));
    try {
      const census = await githubCensus.censusRepo("o/r/extra", null);
      // A `gh auth token` spawn would have failed with a token message instead,
      // and a resolved token would have reached the stub.
      expect(census.failed).toInclude("not owner/name");
      expect(calls()).toBe(0);
      expect(census.prs).toEqual([]);
    } finally {
      if (saved.github === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = saved.github;
      if (saved.gh === undefined) delete process.env.GH_TOKEN;
      else process.env.GH_TOKEN = saved.gh;
    }
  });

  test("the census seam resolves a token from the environment and walks", async () => {
    const saved = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = "env-token";
    try {
      stubCensus(() => ({ nodes: [censusNode({ number: 42 })] }));
      const census = await githubCensus.censusRepo("o/r", null);
      expect(census.provider).toBe("github");
      expect(census.prs.map((pr) => pr.number)).toEqual([42]);
    } finally {
      if (saved === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = saved;
    }
  });
});

describe("census mapping", () => {
  test("a hidden author becomes an empty login rather than a crash", async () => {
    stubCensus(() => ({ nodes: [censusNode({ author: null, number: 5 })] }));
    const census = await readRepoCensus("o/r", "token", null);
    expect(census.prs[0]?.author).toBe("");
    expect(census.prs[0]?.number).toBe(5);
  });

  test("states, drafts, diffs and timestamps map onto the contract", async () => {
    stubCensus(() => ({
      nodes: [
        censusNode({
          number: 2,
          state: "MERGED",
          isDraft: true,
          title: "ship\nit",
          mergedAt: "2026-04-02T10:00:00+02:00",
          closedAt: "2026-04-02T08:00:00Z",
          additions: 10,
          deletions: -1,
          changedFiles: 4,
          mergedBy: { login: "m" },
        }),
        censusNode({ number: 3, state: "CLOSED", mergedBy: { login: "ghost" } }),
      ],
    }));
    const census = await readRepoCensus("o/r", "token", null);
    const [merged, closed] = census.prs;
    expect(merged?.state).toBe("merged");
    expect(merged?.draft).toBe(true);
    // Sanitised: a newline in a title breaks the viewport.
    expect(merged?.title).toBe("ship it");
    // Canonical UTC, so string ordering downstream is chronological.
    expect(merged?.mergedAt).toBe("2026-04-02T08:00:00.000Z");
    expect(merged?.closedAt).toBe("2026-04-02T08:00:00.000Z");
    expect(merged?.additions).toBe(10);
    // A negative diff stat is not evidence of deletions.
    expect(merged?.deletions).toBe(0);
    expect(merged?.files).toBe(4);
    expect(merged?.mergedBy).toBe("m");
    expect(closed?.state).toBe("closed");
    // Empty unless merged, whatever the API attached.
    expect(closed?.mergedBy).toBe("");
    expect(closed?.mergedAt).toBeNull();
  });

  test("a non-https url is dropped rather than carried to a click", async () => {
    stubCensus(() => ({ nodes: [censusNode({ url: "javascript:alert(1)" })] }));
    const census = await readRepoCensus("o/r", "token", null);
    expect(census.prs[0]?.url).toBeNull();
  });

  test("PENDING reviews are dropped and the rest map to acts", async () => {
    stubCensus(() => ({
      nodes: [
        censusNode({
          number: 7,
          reviews: {
            nodes: [
              { state: "APPROVED", submittedAt: "2026-01-02T00:00:00Z", author: { login: "a" } },
              {
                state: "CHANGES_REQUESTED",
                submittedAt: "2026-01-03T00:00:00Z",
                author: { login: "b" },
              },
              { state: "COMMENTED", submittedAt: "2026-01-04T00:00:00Z", author: { login: "c" } },
              { state: "DISMISSED", submittedAt: "2026-01-05T00:00:00Z", author: { login: "d" } },
              // An unsubmitted draft review: nobody has received it.
              { state: "PENDING", submittedAt: null, author: { login: "e" } },
              null,
            ],
          },
        }),
      ],
    }));
    const census = await readRepoCensus("o/r", "token", null);
    expect(census.reviews.map((review) => review.act)).toEqual([
      "approved",
      "changes-requested",
      "commented",
      "dismissed",
    ]);
    expect(census.reviews.map((review) => review.reviewer)).toEqual(["a", "b", "c", "d"]);
    // GitHub timestamps reviews, which is what makes latency computable here.
    expect(census.reviews[0]?.at).toBe("2026-01-02T00:00:00.000Z");
    expect(census.reviews.every((review) => review.number === 7)).toBe(true);
    expect(census.reviews.every((review) => review.repo === "o/r")).toBe(true);
    expect(census.reviewPrecision).toBe("exact");
  });

  test("an incrementally read pull request brings all of its review acts", async () => {
    // The invariant the merging write depends on: a delta carries whole pull
    // requests, never a slice of one. The store replaces a pull request's acts
    // wholesale when it re-reads it, which is only idempotent if the read
    // returns all of them.
    stubSearch(() => ({
      nodes: [
        censusNode({
          number: 2,
          reviews: {
            nodes: [
              { state: "COMMENTED", submittedAt: "2026-05-01T00:00:00Z", author: { login: "a" } },
              { state: "APPROVED", submittedAt: "2026-05-01T00:00:06Z", author: { login: "b" } },
            ],
          },
        }),
      ],
    }));
    const census = await readRepoCensus("o/r", "token", "2026-04-01T00:00:00Z");
    expect(census.reviews.map((review) => review.reviewer)).toEqual(["a", "b"]);
    expect(census.reviews.every((review) => review.number === 2)).toBe(true);
  });
});

describe("the request log", () => {
  test("a throttle is recorded whole, headers and body intact", async () => {
    // The live 403 shape ticket 0023 measured: REST-shaped JSON from Varnish
    // rather than the HTML the 502 path assumes, no `retry-after` at all, and a
    // degenerate header set reading limit 0, used 0, remaining 0.
    const seen = watchTraffic();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
        status: 403,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "x-github-request-id": "C4E2:1F3A:9A",
          "x-ratelimit-limit": "0",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-used": "0",
        },
      })) as unknown as typeof fetch;

    const census = await readRepoCensus("o/r", "token", null);

    // The failure still fails exactly as it did before it was watched.
    expect(census.failed).toInclude("GitHub returned 403");
    expect(census.prs).toEqual([]);

    expect(seen).toHaveLength(1);
    const [request] = seen;
    expect(request?.provider).toBe("github");
    expect(request?.query).toBe("census");
    expect(request?.status).toBe(403);
    // Declared before sending, which is the only way the spend of a response
    // carrying no rate-limit headers is ever visible.
    expect(request?.cost).toBe(1);
    expect(request?.detail).toInclude("403");
    expect(request?.body).toInclude("API rate limit exceeded");
    expect(request?.signals.requestId).toBe("C4E2:1F3A:9A");
    // Zero because the server said zero, and the whole set is kept so a reader
    // can tell this apart from a 502 that stated nothing.
    expect(request?.signals.remaining).toBe(0);
    expect(request?.signals.headers["x-ratelimit-limit"]).toBe("0");
    expect(request?.signals.retryAfter).toBeNull();
  });

  test("a 502 records that it stated no budget at all", async () => {
    const seen = watchTraffic();
    globalThis.fetch = (async () =>
      new Response("<html>502</html>", { status: 502 })) as unknown as typeof fetch;

    await readRepoCensus("o/r", "token", null);

    expect(seen[0]?.status).toBe(502);
    // Absent, not exhausted. The distinction the table exists to keep.
    expect(seen[0]?.signals.remaining).toBeNull();
    expect(seen[0]?.body).toInclude("502");
  });

  test("a success is recorded too, with the budget it observed", async () => {
    const seen = watchTraffic();
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          data: {
            rateLimit: { cost: 1, remaining: 4321 },
            repository: {
              pullRequests: {
                totalCount: 0,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [],
              },
            },
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json", "x-ratelimit-remaining": "4321" },
        },
      )) as unknown as typeof fetch;

    const census = await readRepoCensus("o/r", "token", null);

    expect(census.failed).toBeNull();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.detail).toBeNull();
    expect(seen[0]?.signals.remaining).toBe(4321);
    // Nothing but the columns: a success body is the payload, not evidence.
    expect(seen[0]?.body).toBeNull();
    expect(seen[0]?.signals.headers).toEqual({
      "content-type": "application/json",
      "x-ratelimit-remaining": "4321",
    });
  });

  test("every page of a walk is one row, and the scan declares its own cost", async () => {
    const seen = watchTraffic();

    stubFetch((call) => ({ nodes: 1, hasNextPage: call === 0, endCursor: "c" }));

    await scan(["o/r"], "token");

    // Two filters, one of them paged twice.
    expect(seen).toHaveLength(3);
    expect(seen.every((request) => request.query === "scan")).toBe(true);
    // 101 connections at `first: 50`: one point a page, not the two a hundred cost.
    expect(seen.every((request) => request.cost === 1)).toBe(true);
  });

  test("a request that never got a response is retried, and every attempt is a row", async () => {
    // A reset connection is the one shape where trying again is the whole answer,
    // so this is also where the attempt counter earns its column: three rows for
    // one logical request, numbered.
    const seen = watchTraffic();
    globalThis.fetch = (async () => {
      throw new TypeError("Unable to connect");
    }) as unknown as typeof fetch;

    const census = await readRepoCensus("o/r", "token", null);

    expect(census.failed).toInclude("Unable to connect");
    expect(seen.map((request) => request.attempt)).toEqual([1, 2, 3]);
    expect(seen.every((request) => request.failure === "transient")).toBe(true);
    expect(seen[0]?.status).toBeNull();
    expect(seen[0]?.detail).toInclude("Unable to connect");
    expect(seen[0]?.signals.headers).toEqual({});
  });

  test("a token echoed back is redacted before it is stored", async () => {
    // These rows are written to a file that outlives the process, so the exact
    // secret is replaced rather than a shape being guessed at.
    const seen = watchTraffic();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ errors: [{ message: "bad credential ghp_secret" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const census = await readRepoCensus("o/r", "ghp_secret", null);

    expect(seen[0]?.body).toInclude("bad credential ***");
    expect(seen[0]?.body).not.toInclude("ghp_secret");
    expect(seen[0]?.detail).not.toInclude("ghp_secret");
    expect(census.failed).not.toInclude("ghp_secret");
  });
});

describe("the change probe", () => {
  /**
   * Answers each probe with the newest instant of every project it asked about
   * that `at` names, and records the projects each request asked about.
   */
  function stubProbe(at: Record<string, string>): () => string[][] {
    const asked: string[][] = [];
    globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
      const { variables } = JSON.parse(init.body) as { variables: Record<string, string> };
      const repos: string[] = [];
      for (let i = 0; `o${i}` in variables; i++) repos.push(`${variables[`o${i}`]}/${variables[`n${i}`]}`);
      asked.push(repos);
      const data: Record<string, unknown> = { rateLimit: { cost: 1, remaining: 4999 } };
      repos.forEach((repo, i) => {
        const newest = at[repo];
        data[`r${i}`] = { pullRequests: { nodes: newest === undefined ? [] : [{ updatedAt: newest }] } };
      });
      return new Response(JSON.stringify({ data }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    return () => asked;
  }

  test("one request answers for every project, and a project with no pull requests is absent", async () => {
    const asked = stubProbe({ "o/a": "2026-08-26T12:00:00Z", "o/c": "2026-08-26T11:00:00Z" });

    const latest = await probeMoved(["o/a", "o/b", "o/c"], "token");

    expect(asked()).toEqual([["o/a", "o/b", "o/c"]]);
    expect(latest).toEqual({
      "o/a": "2026-08-26T12:00:00.000Z",
      "o/c": "2026-08-26T11:00:00.000Z",
    });
  });

  test("a fleet past one batch is asked in batches, and every answer is kept", async () => {
    const repos = Array.from({ length: 101 }, (_, i) => `o/r${i}`);
    const asked = stubProbe({ "o/r0": "2026-08-26T10:00:00Z", "o/r100": "2026-08-26T10:30:00Z" });

    const latest = await probeMoved(repos, "token");

    expect(asked().map((batch) => batch.length)).toEqual([100, 1]);
    expect(Object.keys(latest).sort()).toEqual(["o/r0", "o/r100"]);
  });

  test("an empty fleet asks nothing", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("{}");
    }) as unknown as typeof fetch;
    expect(await probeMoved([], "token")).toEqual({});
    expect(called).toBe(false);
  });
});

describe("the index walk", () => {
  /** Answers an index query with numbers only, and counts the pages. */
  function stubIndex(pages: number[][]): () => number {
    let call = 0;
    globalThis.fetch = (async () => {
      const page = pages[Math.min(call++, pages.length - 1)]!;
      return new Response(
        JSON.stringify({
          data: {
            rateLimit: { cost: 1, remaining: 4999 },
            repository: {
              pullRequests: {
                totalCount: pages.flat().length,
                pageInfo: { hasNextPage: call < pages.length, endCursor: `c${call}` },
                nodes: page.map((number) => ({ number, updatedAt: "2026-08-26T10:00:00Z" })),
              },
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    return () => call;
  }

  test("returns every number, across pages", async () => {
    // Numbers and nothing else — which is why a page of these took 0.66s against
    // 4.43s for the same page carrying titles, diffs and fifty reviews each.
    const pages = stubIndex([[9, 8, 7], [6, 5]]);
    const index = await indexRepoCensus("o/r", "token");
    expect(index?.numbers).toEqual([9, 8, 7, 6, 5]);
    expect(pages()).toBe(2);
  });

  test("a truncated walk returns nothing rather than a prefix", async () => {
    // The one mistake that loses real history: a partial list of numbers makes
    // every pull request it did not reach look deleted.
    stubIndex([[1], [2], [3]].concat(Array.from({ length: MAX_PAGES }, (_, i) => [i + 10])));
    const index = await indexRepoCensus("o/r", "token");
    expect(index).toBeNull();
  });

  test("a missing repository fails rather than reading as empty", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ data: { rateLimit: { cost: 1, remaining: 4999 }, repository: null } }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch;
    await expect(indexRepoCensus("o/r", "token")).rejects.toThrow(/no repository/);
  });
});