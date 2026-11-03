import { afterEach, describe, expect, test } from "bun:test";
import { CENSUS_JOB, drain, enqueueCensus, MAX_JOB_ATTEMPTS } from "./queue";
import { Store, CLAIM_TIMEOUT_MS } from "./store";
import { NO_SIGNALS, observeTraffic } from "./traffic";
import { DUTY_BUDGET_MS, waitFor, WINDOW_MS } from "./pace";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  observeTraffic(null);
  delete process.env.GITHUB_TOKEN;
});

const mem = () => Store.open(":memory:");
const AT = new Date("2026-08-26T12:00:00.000Z");

const censusNode = (number: number) => ({
  number,
  title: "t",
  url: "https://github.com/org/repo/pull/1",
  state: "MERGED",
  isDraft: false,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  mergedAt: "2026-01-02T00:00:00Z",
  closedAt: null,
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  author: { login: "alice" },
  mergedBy: { login: "bob" },
  reviews: { nodes: [] },
});

/** Answers either census query with one node, and counts the requests. */
function serveCensus(): () => number {
  let calls = 0;
  globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
    calls += 1;
    const sent = JSON.parse(init.body) as { variables: { q?: string } };
    const body =
      sent.variables.q === undefined
        ? {
            repository: {
              pullRequests: {
                totalCount: 1,
                pageInfo: { hasNextPage: false, endCursor: null },
                nodes: [censusNode(1)],
              },
            },
          }
        : {
            search: {
              issueCount: 1,
              pageInfo: { hasNextPage: false, endCursor: null },
              nodes: [censusNode(1)],
            },
          };
    return new Response(
      JSON.stringify({ data: { rateLimit: { cost: 1, remaining: 4999 }, ...body } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  return () => calls;
}

describe("the queue", () => {
  test("enqueueing the same work twice leaves one job", async () => {
    // `prq census` twice in a row must not double the work, and the unique key is
    // what guarantees it rather than a check the caller has to remember.
    const store = await mem();
    expect(enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT)).toBe(1);
    expect(enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT)).toBe(0);
    expect(store.jobs()).toHaveLength(1);
    store.close();
  });

  test("asking for a whole read widens a job already queued", async () => {
    // Never narrows: `--full` on top of a queued incremental read should widen
    // the work, not quietly downgrade it.
    const store = await mem();
    enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT);
    enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT, true);
    expect(store.jobs()[0]?.whole).toBe(true);
    enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT);
    expect(store.jobs()[0]?.whole).toBe(true);
    store.close();
  });

  test("two claimants cannot take the same job", async () => {
    // The claim transaction is the whole of the mutual exclusion — no lock file,
    // no leader — so this is the property that lets two drainers run at once.
    const store = await mem();
    enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT);
    const first = store.claimJob("one", AT);
    const second = store.claimJob("two", AT);
    expect(first?.repo).toBe("org/a");
    expect(second).toBeNull();
    store.close();
  });

  test("a claim from a killed process becomes claimable again", async () => {
    // The timeout is the cleanup. Nothing sweeps, nothing watches for a pid.
    const store = await mem();
    enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT);
    expect(store.claimJob("killed", AT)?.attempts).toBe(1);
    const later = new Date(AT.getTime() + CLAIM_TIMEOUT_MS + 1000);
    const reclaimed = store.claimJob("next", later);
    expect(reclaimed?.repo).toBe("org/a");
    // And the attempt count carries, so a job that keeps dying still runs out.
    expect(reclaimed?.attempts).toBe(2);
    store.close();
  });

  test("a released job waits until it is due", async () => {
    const store = await mem();
    enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT);
    const job = store.claimJob("one", AT)!;
    const soon = new Date(AT.getTime() + 30_000);
    expect(store.releaseJob(job.id, soon, MAX_JOB_ATTEMPTS)).toBe(true);

    expect(store.claimJob("two", AT)).toBeNull();
    expect(store.claimJob("two", new Date(soon.getTime() + 1))?.repo).toBe("org/a");
    store.close();
  });

  test("a job that keeps failing is dropped rather than kept forever", async () => {
    const store = await mem();
    enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT);
    for (let attempt = 1; attempt < MAX_JOB_ATTEMPTS; attempt++) {
      const job = store.claimJob("one", AT)!;
      expect(store.releaseJob(job.id, null, MAX_JOB_ATTEMPTS)).toBe(true);
    }
    const last = store.claimJob("one", AT)!;
    expect(store.releaseJob(last.id, null, MAX_JOB_ATTEMPTS)).toBe(false);
    expect(store.jobs()).toEqual([]);
    store.close();
  });
});

describe("draining", () => {
  test("an empty queue costs one query and no requests", async () => {
    // No polling loop, nothing waking on a timer. A drain with nothing to do
    // exits, which is what makes a scheduled drainer affordable.
    const store = await mem();
    const calls = serveCensus();
    const outcome = await drain(store);
    expect(outcome.done).toEqual([]);
    expect(outcome.remaining).toBe(0);
    expect(calls()).toBe(0);
    store.close();
  });

  test("works through every job and removes it", async () => {
    process.env.GITHUB_TOKEN = "t";
    const store = await mem();
    const calls = serveCensus();
    enqueueCensus(store, { github: ["org/a", "org/b"], gitlab: [] }, AT);

    const outcome = await drain(store);

    expect(outcome.done.map((p) => p.repo)).toEqual(["org/a", "org/b"]);
    expect(calls()).toBe(2);
    // The outcome lives in `census_run`, so the job row has nothing left to say.
    expect(store.jobs()).toEqual([]);
    expect(store.censusRuns().map((r) => r.repo)).toEqual(["org/a", "org/b"]);
    store.close();
  });

  test("a limit leaves the rest of the queue for the next drain", async () => {
    process.env.GITHUB_TOKEN = "t";
    const store = await mem();
    serveCensus();
    enqueueCensus(store, { github: ["org/a", "org/b", "org/c"], gitlab: [] }, AT);

    const outcome = await drain(store, { limit: 1 });

    expect(outcome.done).toHaveLength(1);
    expect(outcome.remaining).toBe(2);
    store.close();
  });

  describe("projects with a watermark", () => {
    /** Gives each project a watermark, as a completed read would. */
    function read(store: Store, repos: string[], through: string): void {
      for (const repo of repos) {
        store.writeCensus(
          { provider: "github", repo, prs: [], reviews: [], scope: "full", through, reviewPrecision: "exact", failed: null, truncated: false },
          AT,
        );
      }
    }

    /**
     * Answers a grouped search with one node per `[repo, number]`, any other
     * query with one node, and records the query names in order.
     */
    function serveGroup(rows: Array<[string, number]>): () => string[] {
      const asked: string[] = [];
      globalThis.fetch = (async (_url: unknown, init: { body: string }) => {
        const sent = JSON.parse(init.body) as { query: string; variables: { q?: string } };
        const name = /query (\w+)/.exec(sent.query)?.[1] ?? "?";
        asked.push(name);
        const nodes =
          name === "CensusGroup"
            ? rows.map(([repo, number]) => ({ ...censusNode(number), repository: { nameWithOwner: repo } }))
            : [censusNode(1)];
        const body =
          sent.variables.q === undefined
            ? { repository: { pullRequests: { totalCount: 1, pageInfo: { hasNextPage: false, endCursor: null }, nodes } } }
            : { search: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes } };
        return new Response(
          JSON.stringify({ data: { rateLimit: { cost: 1, remaining: 4999 }, ...body } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch;
      return () => asked;
    }

    test("are read together in one search, and each row lands in its own project", async () => {
      process.env.GITHUB_TOKEN = "t";
      const store = await mem();
      read(store, ["org/a", "org/b", "org/c"], "2026-08-26T09:00:00.000Z");
      // GitHub's casing, not the configured one, and nothing at all for org/c.
      const asked = serveGroup([["Org/A", 7], ["org/b", 8], ["org/b", 9]]);
      enqueueCensus(store, { github: ["org/a", "org/b", "org/c", "org/new"], gitlab: [] }, AT);

      const outcome = await drain(store);

      // One grouped search for the three that have a watermark; the new project
      // has nothing to be incremental from, so it is walked on its own.
      expect(asked()).toEqual(["CensusGroup", "Census"]);
      expect(outcome.done.map((p) => [p.repo, p.scope, p.prs])).toEqual([
        ["org/a", "incremental", 1],
        ["org/b", "incremental", 2],
        ["org/c", "incremental", 0],
        ["org/new", "full", 1],
      ]);
      expect(store.censusPrs().map((pr) => `${pr.repo}#${pr.number}`).sort()).toEqual([
        "org/a#7",
        "org/b#8",
        "org/b#9",
        "org/new#1",
      ]);
      expect(store.jobs()).toEqual([]);
      store.close();
    });

    test("a row the group cannot place sends every member back to its own read", async () => {
      // A renamed or transferred repository answers under a name nobody asked
      // for. Guessing would credit its rows to nobody and advance the watermark
      // past them, so they would never be read.
      process.env.GITHUB_TOKEN = "t";
      const store = await mem();
      read(store, ["org/a", "org/b"], "2026-08-26T09:00:00.000Z");
      const asked = serveGroup([["org/a", 7], ["elsewhere/b", 8]]);
      enqueueCensus(store, { github: ["org/a", "org/b"], gitlab: [] }, AT);

      const outcome = await drain(store);

      expect(asked()).toEqual(["CensusGroup", "CensusSearch", "CensusSearch"]);
      expect(outcome.done.map((p) => [p.repo, p.prs])).toEqual([["org/a", 1], ["org/b", 1]]);
      store.close();
    });
  });

  test("a project's own failure finishes its job rather than parking it", async () => {
    // `performCensus` turns a project failure into a progress row — the history is
    // left alone and the failure is recorded — so the job is done either way. A
    // job that outlived every failed read would retry a renamed repo for ever.
    process.env.GITHUB_TOKEN = "t";
    const store = await mem();
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: { repository: null } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;
    enqueueCensus(store, { github: ["org/gone"], gitlab: [] }, AT);

    const outcome = await drain(store);

    expect(outcome.done[0]?.failed).toInclude("no repository");
    expect(store.jobs()).toEqual([]);
    expect(store.censusRuns()[0]?.failed).toInclude("no repository");
    store.close();
  });

  test("a cancelled drain hands its job straight back", async () => {
    process.env.GITHUB_TOKEN = "t";
    const store = await mem();
    serveCensus();
    enqueueCensus(store, { github: ["org/a"], gitlab: [] }, AT);
    const controller = new AbortController();
    controller.abort();

    await expect(drain(store, { signal: controller.signal })).rejects.toThrow();
    // Still there, still due: a cancelled job is not a failed one.
    expect(store.jobs()).toHaveLength(1);
    expect(store.jobs()[0]?.notBefore ?? null).toBeNull();
    store.close();
  });
});

describe("pacing", () => {
  test("a short burst never waits", () => {
    // An interactive sync is four requests of about a second. The window has to
    // fill before anything sleeps, which is what keeps the sync feeling instant.
    const now = Date.parse("2026-08-26T12:00:00.000Z");
    const burst = [1, 2, 3, 4].map((n) => ({ at: now - n * 100, ms: 1000 }));
    expect(waitFor(burst, now)).toBe(0);
  });

  test("sustained spend waits exactly long enough for the window to roll", () => {
    // GitHub's rule is 60s of GraphQL time per 60s real, unobservable, so prq
    // holds itself to half of it. Five 7-second pages is 35s — 5s over — so the
    // wait is however long it takes for 5s of spend to age out.
    const now = Date.parse("2026-08-26T12:00:00.000Z");
    const pages = [0, 1, 2, 3, 4].map((n) => ({ at: now - WINDOW_MS + 1000 + n * 7000, ms: 7000 }));
    const spent = pages.reduce((total, row) => total + row.ms, 0);
    expect(spent).toBeGreaterThan(DUTY_BUDGET_MS);

    const wait = waitFor(pages, now);
    // The first page expires 1000ms from now, and dropping it takes the spend to
    // 28s, under the budget.
    expect(wait).toBe(1000);
  });

  test("what fell out of the window does not count", () => {
    const now = Date.parse("2026-08-26T12:00:00.000Z");
    const old = [{ at: now - WINDOW_MS - 1, ms: 600_000 }];
    expect(waitFor(old, now)).toBe(0);
  });

  test("a request is paced by the store's own log, and unpaced without one", async () => {
    // The pacer has no counter of its own: it reads the request log ticket 0027
    // already keeps. A caller with no store installed is not paced at all, which
    // is why the tests above are instant.
    const store = await mem();
    for (let i = 0; i < 10; i++) {
      store.recordRequest({
        provider: "github",
        query: "census",
        at: new Date().toISOString(),
        ms: 5000,
        attempt: 1,
        status: 200,
        cost: 1,
        failure: null,
        detail: null,
        body: null,
        signals: { ...NO_SIGNALS },
      });
    }
    const spend = store.recentSpend("github", WINDOW_MS);
    expect(spend).toHaveLength(10);
    expect(waitFor(spend, Date.now())).toBeGreaterThan(0);
    store.close();
  });
});
