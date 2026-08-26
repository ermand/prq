import { describe, expect, test } from "bun:test";
import { PAGE_SIZE } from "./census";
import {
  buildSearchQuery,
  censusCost,
  isValidRepo,
  pointCost,
  PR_FIELDS,
  scanCost,
  SCAN_FILTERS,
  SCAN_QUERY,
} from "./query";

describe("buildSearchQuery", () => {
  test("scopes every repo and keeps the filter", () => {
    const q = buildSearchQuery(["o/a", "o/b"], "review-requested:@me");
    expect(q).toBe("is:pr is:open repo:o/a repo:o/b review-requested:@me");
  });

  test("refuses an empty repo list rather than searching all of GitHub", () => {
    // Without repo: qualifiers the query would match the entire site.
    expect(() => buildSearchQuery([], "involves:@me")).toThrow(/no repositories/);
  });

  test("always constrains to open pull requests", () => {
    for (const filter of SCAN_FILTERS) {
      expect(buildSearchQuery(["o/a"], filter)).toStartWith("is:pr is:open ");
    }
  });
});

describe("scan filters", () => {
  test("the queue has its own query because involves excludes it", () => {
    // Measured: involves:@me missed 27 of 32 review requests for one user.
    // Qualifiers are ANDed, so one query cannot cover both.
    expect(SCAN_FILTERS).toEqual(["review-requested:@me", "involves:@me"]);
  });
});

describe("SCAN_QUERY", () => {
  test("selects the fields the domain model reads", () => {
    for (const field of [
      "viewerDidAuthor",
      "viewerLatestReview",
      "viewerLatestReviewRequest",
      "latestOpinionatedReviews",
      "statusCheckRollup",
      "stackEntry",
      "headRefOid",
    ]) {
      expect(PR_FIELDS).toInclude(field);
    }
  });

  test("does not select mergeStateStatus", () => {
    // It doubles query latency and adds nothing over mergeable + rollup.
    expect(PR_FIELDS).not.toInclude("mergeStateStatus");
  });

  test("exposes paging and identity", () => {
    expect(SCAN_QUERY).toInclude("hasNextPage");
    expect(SCAN_QUERY).toInclude("endCursor");
    expect(SCAN_QUERY).toInclude("viewer { login }");
  });
});

describe("isValidRepo", () => {
  test("accepts owner/name and rejects anything else", () => {
    expect(isValidRepo("cli/cli")).toBe(true);
    expect(isValidRepo("my-org/my.repo_1")).toBe(true);
    expect(isValidRepo("cli")).toBe(false);
    expect(isValidRepo("a/b/c")).toBe(false);
    expect(isValidRepo("https://github.com/cli/cli")).toBe(false);
    expect(isValidRepo("cli/cli is:private")).toBe(false);
    expect(isValidRepo("")).toBe(false);
  });
});

describe("declared point cost", () => {
  test("reproduces every cost measured live", () => {
    // Ticket 0023's table, all eight successful measurements, connections in
    // and the charged cost out. The docs call this calculation rough; it was
    // exact 8/8, and these rows are the only reason prq is allowed to price a
    // request before sending it.
    const measured: [connections: number, charged: number][] = [
      [0, 1], // `rateLimit` alone: the floor, never zero
      [101, 1], // CENSUS_QUERY @100 — 1.01 rounds down
      [201, 2], // SCAN_QUERY @100
      [301, 3],
      [2626, 26],
      [5252, 53], // 52.52 rounds up
      [6151, 62],
      [10501, 105], // the query that 502'd, and was billed 115
    ];
    for (const [connections, charged] of measured) {
      expect(pointCost(connections)).toBe(charged);
    }
  });

  test("prices prq's own two queries at their measured cost", () => {
    expect(scanCost(100)).toBe(2);
    expect(censusCost(100)).toBe(1);
    // The census page size is the live one, so a change to it has to come back
    // through here: cost rises with the enclosing `first`, and a timeout is
    // billed the declared cost plus ten.
    expect(censusCost(PAGE_SIZE)).toBe(1);
  });

  test("a cheaper page is never cheaper than the floor", () => {
    // Halving a page on a 502 is the documented response, and this is where it
    // stops paying: a cost-1 query still costs 11 points when it times out.
    expect(censusCost(25)).toBe(1);
    expect(scanCost(1)).toBe(1);
  });
});
