import { describe, expect, test } from "bun:test";
import {
  attemptCost,
  classify,
  ForgeError,
  MAX_ATTEMPTS,
  MIN_PAGE,
  retryDelay,
  sleep,
  thinning,
  WAIT_CEILING_MS,
} from "./throttle";
import { captureSignals, NO_SIGNALS, type ForgeSignals } from "./traffic";

const signals = (headers: Record<string, string>): ForgeSignals =>
  captureSignals(new Headers(headers));

describe("classifying a live failure shape", () => {
  test("a 403 rate limit is a throttle, and a 403 refusal is not", () => {
    // The fork the whole file turns on. Ticket 0023 measured a real 403 rate
    // limit carrying a degenerate header set — limit 0, used 0, remaining 0 —
    // and no `retry-after` at all, while a permissions 403 states neither.
    expect(
      classify({
        provider: "github",
        status: 403,
        signals: signals({
          "x-ratelimit-limit": "0",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-used": "0",
        }),
      }),
    ).toBe("throttled");
    expect(classify({ provider: "github", status: 403, signals: NO_SIGNALS })).toBe("denied");
  });

  test("a 502 is the query's fault, never the clock's", () => {
    // 0023: five 502s clustered at 10.63–10.85s, an identical query failed
    // identically 60s later four times, and thinning it to `first: 25` returned
    // 200. If this ever reads as `throttled` the queue will sleep on a wall it
    // could have walked around.
    expect(classify({ provider: "github", status: 502, signals: NO_SIGNALS })).toBe("too-fat");
    expect(classify({ provider: "github", status: 504, signals: NO_SIGNALS })).toBe("too-fat");
  });

  test("a dead credential is denied, not transient", () => {
    // Retrying a GitLab 401 is worse than useless: it is metered against the
    // 500/min unauthenticated per-IP bucket shared with every other tool.
    expect(classify({ provider: "gitlab", status: 401, signals: NO_SIGNALS })).toBe("denied");
  });

  test("a 429 is a throttle on either provider", () => {
    expect(
      classify({ provider: "gitlab", status: 429, signals: signals({ "retry-after": "60" }) }),
    ).toBe("throttled");
    expect(classify({ provider: "github", status: 429, signals: NO_SIGNALS })).toBe("throttled");
  });

  test("no response at all is transient", () => {
    expect(classify({ provider: "github", status: null, signals: NO_SIGNALS })).toBe("transient");
    // GitLab's 503 is Gitaly exhaustion — the one status measured to recover
    // cleanly, a 200 eight seconds later.
    expect(classify({ provider: "gitlab", status: 503, signals: NO_SIGNALS })).toBe("transient");
  });

  test("a complexity rejection and a server-side timeout are both too fat", () => {
    // Both arrive as HTTP 200 with `errors[]`. The rejection has no data and
    // ~34ms of runtime; the timeout has partial data and ~30s.
    expect(
      classify({
        provider: "gitlab",
        status: 200,
        signals: signals({ "x-runtime": "0.034" }),
        errors: [{ message: "Query has complexity of 362, which exceeds max complexity of 250" }],
        hasData: false,
      }),
    ).toBe("too-fat");
    expect(
      classify({
        provider: "gitlab",
        status: 200,
        signals: signals({ "x-runtime": "29.8" }),
        errors: [{ message: "Request timed out" }],
        hasData: true,
      }),
    ).toBe("too-fat");
    expect(
      classify({
        provider: "github",
        status: 200,
        signals: NO_SIGNALS,
        errors: [{ type: "MAX_NODE_LIMIT_EXCEEDED" }],
        hasData: false,
      }),
    ).toBe("too-fat");
  });

  test("a question the forge refuses to answer is broken, and stays broken", () => {
    // A renamed field or a bad argument. Retrying it burns budget on every page
    // and cannot succeed.
    expect(
      classify({
        provider: "github",
        status: 200,
        signals: NO_SIGNALS,
        errors: [{ message: "Field 'nope' doesn't exist on type 'PullRequest'" }],
        hasData: false,
      }),
    ).toBe("broken");
    expect(classify({ provider: "github", status: 404, signals: NO_SIGNALS })).toBe("broken");
  });

  test("GitHub answering with a null field and an error is broken, not too fat", () => {
    // Measured live 2026-08-26, and it cost three requests to learn: a repository
    // that does not exist comes back as HTTP 200, `data: { repository: null }`
    // and a `NOT_FOUND` error. Read as partial-data-means-timeout — which is
    // GitLab's rule and only GitLab's — the walk halved its page three times over
    // a project that was never there.
    expect(
      classify({
        provider: "github",
        status: 200,
        signals: NO_SIGNALS,
        errors: [{ type: "NOT_FOUND" }],
        hasData: true,
      }),
    ).toBe("broken");
  });
});

describe("what each class does", () => {
  test("a stated wait inside the ceiling is obeyed", () => {
    const wait = retryDelay("throttled", 1, signals({ "retry-after": "5" }));
    expect(wait).toBe(5000);
  });

  test("a wait past the ceiling is reported instead of slept", () => {
    // GitHub's documented minimum for a secondary limit is a whole minute, and a
    // foreground command that pauses that long is indistinguishable from a hang.
    // The census is resumable, so reporting costs nothing but the rest of the run.
    expect(retryDelay("throttled", 1, signals({ "retry-after": "60" }))).toBeNull();
    expect(WAIT_CEILING_MS).toBeLessThan(60_000);
  });

  test("a reset time is read as epoch seconds, and a stale one means go now", () => {
    const now = Date.parse("2026-08-26T12:00:00.000Z");
    expect(
      retryDelay(
        "throttled",
        1,
        signals({ "x-ratelimit-reset": String(Math.floor(now / 1000) + 8) }),
        now,
      ),
    ).toBe(8000);
    expect(
      retryDelay("throttled", 1, signals({ "ratelimit-reset": String(Math.floor(now / 1000) - 30) }), now),
    ).toBe(0);
  });

  test("a throttle that states nothing is never guessed at", () => {
    // Sleeping on a number nobody sent is how a client hammers a wall it cannot
    // see — and 0023 measured that the binding limit is invisible.
    expect(retryDelay("throttled", 1, NO_SIGNALS)).toBeNull();
  });

  test("waiting never answers a query that was too heavy", () => {
    expect(retryDelay("too-fat", 1, NO_SIGNALS)).toBeNull();
  });

  test("a transient failure backs off, and gives up at the attempt ceiling", () => {
    const first = retryDelay("transient", 1, NO_SIGNALS)!;
    const second = retryDelay("transient", 2, NO_SIGNALS)!;
    expect(first).toBeGreaterThanOrEqual(500);
    expect(second).toBeGreaterThanOrEqual(1000);
    expect(retryDelay("transient", MAX_ATTEMPTS, NO_SIGNALS)).toBeNull();
  });

  test("nothing retries a credential, a bad query, or a Ctrl-C", () => {
    for (const failure of ["denied", "broken", "cancelled"] as const) {
      expect(retryDelay(failure, 1, NO_SIGNALS)).toBeNull();
    }
  });

  test("an attempt is priced in points on GitHub and in nothing on GitLab", () => {
    // The measured asymmetry: GitHub bills a timed-out query its declared cost
    // plus ten, GitLab bills one flat request whatever happens.
    expect(attemptCost("github", 1)).toBe(11);
    expect(attemptCost("github", 105)).toBe(115);
    expect(attemptCost("gitlab", null)).toBe(0);
  });
});

describe("asking for less", () => {
  test("halves the page until it works, and keeps the size that did", async () => {
    const asked: number[] = [];
    const { page, first } = await thinning(100, async (size) => {
      asked.push(size);
      if (size > 25) throw new ForgeError("too heavy", "too-fat");
      return "ok";
    });
    expect(asked).toEqual([100, 50, 25]);
    expect(page).toBe("ok");
    expect(first).toBe(25);
  });

  test("stops at the floor rather than grinding down to one node", async () => {
    // Below 25 the page is not the problem — a thinner field set is, and that is
    // a different decision.
    const asked: number[] = [];
    await expect(
      thinning(100, async (size) => {
        asked.push(size);
        throw new ForgeError("too heavy", "too-fat");
      }),
    ).rejects.toThrow("too heavy");
    expect(asked.at(-1)).toBe(MIN_PAGE);
  });

  test("passes any other failure straight out", async () => {
    let calls = 0;
    await expect(
      thinning(100, async () => {
        calls += 1;
        throw new ForgeError("gone", "denied");
      }),
    ).rejects.toThrow("gone");
    expect(calls).toBe(1);
  });
});

describe("waiting", () => {
  test("a Ctrl-C during a wait is immediate, not deferred to the end", async () => {
    // The difference between a responsive command and one that ignores you.
    const controller = new AbortController();
    const started = Date.now();
    const waiting = sleep(30_000, controller.signal);
    controller.abort(new Error("interrupted"));
    await expect(waiting).rejects.toThrow("interrupted");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("an already-aborted signal never sleeps at all", async () => {
    await expect(sleep(30_000, AbortSignal.abort())).rejects.toThrow();
    await expect(sleep(0, AbortSignal.abort())).rejects.toThrow();
  });
});
