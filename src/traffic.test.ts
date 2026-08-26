import { afterEach, describe, expect, test } from "bun:test";
import {
  captureBody,
  captureSignals,
  currentTraffic,
  NO_SIGNALS,
  observeTraffic,
  recordTraffic,
  redact,
  type ForgeRequest,
} from "./traffic";

afterEach(() => {
  observeTraffic(null);
});

const request = (over: Partial<ForgeRequest> = {}): ForgeRequest => ({
  provider: "github",
  query: "scan",
  at: "2026-08-26T10:00:00.000Z",
  ms: 12,
  status: 200,
  cost: 2,
  attempt: 1,
  failure: null,
  detail: null,
  body: null,
  signals: NO_SIGNALS,
  ...over,
});

describe("captured signals", () => {
  test("keeps both providers' rate-limit families and the named singles", () => {
    const signals = captureSignals(
      new Headers({
        "x-ratelimit-limit": "5000",
        "x-ratelimit-remaining": "4998",
        "x-github-request-id": "ABCD:1234",
        "content-type": "application/json",
        "retry-after": "60",
        "x-runtime": "0.034",
      }),
    );

    expect(signals.remaining).toBe(4998);
    expect(signals.requestId).toBe("ABCD:1234");
    expect(signals.retryAfter).toBe("60");
    expect(signals.runtime).toBe("0.034");
    expect(signals.contentType).toBe("application/json");
    // The whole set is kept for the failure shapes nobody has met yet, and
    // `limit` is the one that proves a 403's headers were degenerate.
    expect(signals.headers["x-ratelimit-limit"]).toBe("5000");
  });

  test("names the bucket GitLab charged", () => {
    // Measured in ticket 0025: a dead token's 401 is billed to the
    // unauthenticated per-IP bucket, and `ratelimit-name` is what says so.
    const signals = captureSignals(
      new Headers({
        "ratelimit-limit": "500",
        "ratelimit-name": "throttle_unauthenticated_api",
        "ratelimit-observed": "3",
        "ratelimit-remaining": "497",
      }),
    );

    expect(signals.bucket).toBe("throttle_unauthenticated_api");
    expect(signals.remaining).toBe(497);
  });

  test("an absent budget is null, and a stated zero is zero", () => {
    // The distinction the whole table turns on. A GitHub 502 carries no
    // `x-ratelimit-*` at all; a 403 rate limit carries the full set reading
    // zero. Storing the first as 0 would fabricate an exhausted budget, and a
    // future pacer would sleep for an hour on a query-shape failure.
    expect(captureSignals(new Headers({ "content-type": "text/html" })).remaining).toBeNull();
    expect(
      captureSignals(
        new Headers({
          "x-ratelimit-limit": "0",
          "x-ratelimit-remaining": "0",
          "x-ratelimit-used": "0",
        }),
      ).remaining,
    ).toBe(0);
  });

  test("a budget that is not an integer is absent, not zero", () => {
    expect(captureSignals(new Headers({ "x-ratelimit-remaining": "" })).remaining).toBeNull();
    expect(captureSignals(new Headers({ "x-ratelimit-remaining": "lots" })).remaining).toBeNull();
    expect(captureSignals(new Headers({ "x-ratelimit-remaining": "1.5" })).remaining).toBeNull();
  });

  test("drops everything not on the allowlist", () => {
    // These rows outlive the process in a file, so the header set is an
    // allowlist rather than a copy with a couple of names removed.
    const signals = captureSignals(
      new Headers({
        "set-cookie": "session=secret",
        authorization: "bearer nope",
        server: "GitHub.com",
        "content-type": "application/json",
      }),
    );

    expect(Object.keys(signals.headers)).toEqual(["content-type"]);
  });

  test("a header value is remote text: sanitised and bounded", () => {
    const signals = captureSignals(
      new Headers({ "x-github-request-id": `a\u001b[2Jb${"c".repeat(400)}` }),
    );

    expect(signals.requestId).not.toContain("\u001b");
    expect(signals.requestId!.length).toBe(200);
  });
});

describe("captured bodies", () => {
  test("keeps the first bytes, sanitised and token-free", () => {
    expect(captureBody("Retry later\n", "glpat-shaped-secret")).toBe("Retry later ");
    expect(captureBody("leaked glpat-shaped-secret here", "glpat-shaped-secret")).toBe(
      "leaked *** here",
    );
    expect(captureBody("x".repeat(900), "").length).toBe(500);
  });

  test("nothing shorter than a credential is treated as one", () => {
    // Without a floor a one-character token turns every message containing that
    // letter into rubble — "GitLab returned 429" became "Gi***Lab re***urned
    // 429" on a test whose token was `t`. No real credential is this short.
    expect(redact("GitLab returned 429", "t")).toBe("GitLab returned 429");
    expect(redact("nothing to hide", "")).toBe("nothing to hide");
    expect(redact("holds glpat-shaped-secret", "glpat-shaped-secret")).toBe("holds ***");
  });
});

describe("the traffic sink", () => {
  test("records to the installed sink and stops when it is removed", () => {
    const seen: ForgeRequest[] = [];
    const sink = { recordRequest: (r: ForgeRequest) => void seen.push(r) };

    expect(observeTraffic(sink)).toBeNull();
    expect(currentTraffic()).toBe(sink);
    recordTraffic(request());
    observeTraffic(null);
    recordTraffic(request({ query: "census" }));

    expect(seen.map((r) => r.query)).toEqual(["scan"]);
  });

  test("a failing sink never fails the request", () => {
    // The log is evidence about a fetch, not part of it. A full disk must not
    // turn a working scan into a failed one.
    observeTraffic({
      recordRequest: () => {
        throw new Error("disk full");
      },
    });

    expect(() => recordTraffic(request())).not.toThrow();
  });
});
