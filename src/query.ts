/**
 * GraphQL for the scan and the census.
 *
 * A scan is two searches, not a walk over the repository list — see wayfinder
 * ticket 0013. `involves:` covers author, assignee, mentions and commenter but
 * *excludes* review requests, so the queue needs its own query; search
 * qualifiers are ANDed with no way to OR them.
 */

import { REVIEW_PAGE } from "./census";

/** Every field the domain model needs, in one round trip. */
export const PR_FIELDS = `
  id number title url isDraft createdAt updatedAt headRefOid baseRefName
  mergeable reviewDecision
  author { login }
  repository { nameWithOwner }
  viewerDidAuthor
  viewerLatestReview { state }
  viewerLatestReviewRequest { asCodeOwner }
  latestOpinionatedReviews(first: 100) { nodes { state author { login } commit { oid } } }
  stack { number size }
  stackEntry { position }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
`;

export const SCAN_QUERY = `
query Scan($q: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining }
  viewer { login }
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { ${PR_FIELDS} } }
  }
}`;

/**
 * The points GitHub will charge for a query, computed before it is sent.
 *
 * GitHub's documented method — sum the requests each unique connection needs,
 * assuming every one reaches its `first`/`last` limit, then divide by 100 and
 * round to nearest, minimum 1 — is described in the docs as rough. Ticket 0023
 * measured it exact in 8 of 8 successful probes, including the round-to-nearest
 * edge (101 connections → 1, not 2) and a 105-point query.
 *
 * Worth computing rather than reading back off the response, because the one
 * response that cannot tell you is the one that matters: a timed-out GraphQL
 * query is billed its **full declared cost plus ten** — 105 measured as 115,
 * twice — on a 502 that carries no `x-ratelimit-*` headers at all.
 */
export function pointCost(connections: number): number {
  return Math.max(1, Math.round(connections / 100));
}

/**
 * `SCAN_QUERY`'s declared cost at a given page size.
 *
 * `search` is one request; the two connections inside `PR_FIELDS` —
 * `latestOpinionatedReviews(first: 100)` and `commits(last: 1)` — are each
 * enclosed by it and so cost one request per node. 201 connections at
 * `first: 100`, which is **2** points, measured. Note that this corrects the
 * fetch map's "2 GraphQL requests per provider at cost 1 each": a sync is 4
 * points per provider, not 2.
 */
export function scanCost(first: number): number {
  return pointCost(1 + 2 * first);
}

/** The two halves of a scan. Order is the order they are rendered in. */
export const SCAN_FILTERS = ["review-requested:@me", "involves:@me"] as const;

export type ScanFilter = (typeof SCAN_FILTERS)[number];

export function buildSearchQuery(repos: string[], filter: ScanFilter): string {
  if (repos.length === 0) {
    throw new Error("no repositories configured — nothing to scan");
  }
  // Validated here, at the sink, not only in the config loader: anything that
  // is not owner/name can inject a qualifier and widen the search scope.
  const bad = repos.filter((repo) => !isValidRepo(repo));
  if (bad.length > 0) {
    throw new Error(`not owner/name: ${bad.map((r) => JSON.stringify(r)).join(", ")}`);
  }
  const scope = repos.map((r) => `repo:${r}`).join(" ");
  return `is:pr is:open ${scope} ${filter}`;
}

const REPO_PATTERN = /^[\w.-]+\/[\w.-]+$/;

export function isValidRepo(repo: string): boolean {
  return REPO_PATTERN.test(repo);
}

/**
 * Every field a census row needs, shared by the two ways of reaching one.
 *
 * Shared rather than repeated: the full walk and the incremental search store
 * rows into the same table through the same mapper, so a field present in one
 * selection and absent from the other would write two different shapes for the
 * same pull request depending on how it was found.
 */
const CENSUS_PR_FIELDS = `
  number title url state isDraft createdAt updatedAt mergedAt closedAt
  additions deletions changedFiles
  author { login }
  mergedBy { login }
  reviews(first: ${REVIEW_PAGE}) { nodes { state submittedAt author { login } } }
`;

/**
 * GraphQL for the census.
 *
 * The scan cannot answer census questions: search is ego-scoped and open-only,
 * and `search` refuses to page past 1000 results, which the 3309-PR repo blows
 * straight through. The repository connection has no such ceiling.
 *
 * This exact selection was measured live against that repo: 100 nodes with
 * their reviews nested cost **1** rate-limit point per page and returned in
 * about 7s with no errors. Nesting the reviews is what keeps it at one point —
 * a per-PR follow-up query would cost 34 pages plus 3309 requests.
 *
 * UPDATED_AT DESC is load-bearing: it is what makes an incremental census sound.
 * Newest first means the first row older than the caller's watermark ends the
 * walk, with no risk of an older-but-unseen row hiding on a later page.
 */
export const CENSUS_QUERY = `
query Census($owner: String!, $name: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    pullRequests(first: $first, after: $after, states: [OPEN, CLOSED, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { ${CENSUS_PR_FIELDS} }
    }
  }
}`;

/**
 * The incremental census: the pull requests of one project that moved since a
 * given instant, with their reviews, in one request.
 *
 * Measured live (ticket 0024, re-measured 2026-08-26 while building 0028):
 * `search` returned 170 pull requests across all three states with 228 review
 * acts at **cost 1**, against 27 points for the full walk of the same project.
 * It is the transport the scan already uses, and the node selection is shared
 * with `CENSUS_QUERY` above so the two can never drift into storing different
 * shapes for the same row.
 *
 * Its one hard limit is that `search` refuses to page past 1000 results
 * (`SEARCH_CAP`), which is why the caller checks `issueCount` before trusting
 * the walk rather than after paging it.
 */
export const CENSUS_SEARCH_QUERY = `
query CensusSearch($q: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining }
  search(query: $q, type: ISSUE, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { ${CENSUS_PR_FIELDS} } }
  }
}`;

/**
 * An instant a search qualifier may be built from.
 *
 * Strict on purpose: the watermark comes back out of the database, and anything
 * that is not exactly an instant could carry a space and with it a second
 * qualifier — the same injection `buildSearchQuery` refuses repo names for.
 */
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/**
 * The search for everything in one project that moved at or after `since`.
 *
 * `updated:>=` is inclusive, measured; combined with the watermark's margin that
 * means the boundary rows are deliberately re-read, which is why the write has
 * to be idempotent rather than additive.
 */
export function buildCensusSearch(repo: string, since: string): string {
  if (!isValidRepo(repo)) throw new Error(`not owner/name: ${JSON.stringify(repo)}`);
  if (!INSTANT.test(since)) throw new Error(`not an instant: ${JSON.stringify(since)}`);
  return `repo:${repo} is:pr updated:>=${since}`;
}

/**
 * How many projects one grouped census search covers. 57 per-project groups
 * were measured accepted at 4069 characters; fifty leaves room.
 */
export const CENSUS_GROUP = 50;

/**
 * The incremental census for several projects at once: each project's moved
 * pull requests, **each against its own watermark**, in one search.
 *
 * `ISSUE_ADVANCED` rather than `ISSUE`, because only GitHub's advanced search
 * takes `OR` and parentheses, and that is what lets every project keep its own
 * floor. One shared floor would have to be the oldest. That is the mistake the
 * old change probe made: one stale project drags every other project's
 * already-read history back into the result. Measured live: `backend` since
 * 10-20 (75) and `admin-panel` since 11-01 (1) came back as exactly 76.
 *
 * `repository` is selected because the rows come back interleaved and have to
 * be dealt back to the project they belong to.
 */
export const CENSUS_GROUP_QUERY = `
query CensusGroup($q: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining }
  search(query: $q, type: ISSUE_ADVANCED, first: $first, after: $after) {
    issueCount
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { repository { nameWithOwner } ${CENSUS_PR_FIELDS} } }
  }
}`;

/** `is:pr ((repo:a updated:>=A) OR (repo:b updated:>=B) …)`, every part validated. */
export function buildCensusGroupSearch(members: Array<{ repo: string; since: string }>): string {
  if (members.length === 0) throw new Error("no projects to search");
  if (members.length > CENSUS_GROUP) {
    throw new Error(`a grouped search covers at most ${CENSUS_GROUP} projects, not ${members.length}`);
  }
  const parts = members.map(({ repo, since }) => {
    if (!isValidRepo(repo)) throw new Error(`not owner/name: ${JSON.stringify(repo)}`);
    if (!INSTANT.test(since)) throw new Error(`not an instant: ${JSON.stringify(since)}`);
    return `(repo:${repo} updated:>=${since})`;
  });
  return `is:pr (${parts.join(" OR ")})`;
}

/**
 * How many projects one change probe asks about. One `pullRequests(first: 1)`
 * connection each, so a hundred of them is still `pointCost(100)` — one point.
 */
export const PROBE_BATCH = 100;

/**
 * The change probe: the newest pull-request instant of each of many projects, in
 * **one** request.
 *
 * One aliased `repository` lookup per project rather than a search, and it
 * replaced one. The search had to take a single floor for the whole fleet, so
 * the oldest watermark set it. One stale project pushed it back far enough that
 * the result set paged up to nine times, or passed `SEARCH_CAP` and ruled
 * nothing out. On 2026-10-27 the probe came back incomplete and all 54 projects
 * were read. Three of them had no pull requests at all. This shape takes no
 * floor, does not page and has no cap. Measured live over 57 repositories: cost
 * 1, 2.8–4.7s.
 *
 * It never advances a watermark, and that is load-bearing rather than cautious:
 * the read that follows is a search, and the search index is eventually
 * consistent. A project is only ever trusted forward by a read that actually
 * looked at it.
 *
 * Owners and names travel as variables, never as query text, so no project path
 * can reach the GraphQL itself.
 */
export function buildCensusProbe(repos: string[]): {
  query: string;
  variables: Record<string, string>;
} {
  if (repos.length === 0) throw new Error("no projects to probe");
  if (repos.length > PROBE_BATCH) {
    throw new Error(`a probe asks about at most ${PROBE_BATCH} projects, not ${repos.length}`);
  }
  const variables: Record<string, string> = {};
  const declared: string[] = [];
  const selected: string[] = [];
  repos.forEach((repo, i) => {
    const { owner, name } = splitRepo(repo);
    variables[`o${i}`] = owner;
    variables[`n${i}`] = name;
    declared.push(`$o${i}: String!, $n${i}: String!`);
    selected.push(
      `r${i}: repository(owner: $o${i}, name: $n${i}) { pullRequests(first: 1, states: [OPEN, CLOSED, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { updatedAt } } }`,
    );
  });
  return {
    query: `query CensusProbe(${declared.join(", ")}) {\n  rateLimit { cost remaining }\n  ${selected.join("\n  ")}\n}`,
    variables,
  };
}

/**
 * The index walk: every pull request number one project has, and when each last
 * moved. No payload at all.
 *
 * This is what makes reconciliation cheap. A full payload page carries 5,100
 * declared nodes and took **4.43s**; this page carries 100 and took **0.66s**,
 * for the same one point — measured back to back on a 336-pull-request project.
 * Since the only thing reconciliation needs is *which numbers still exist*,
 * re-downloading the title, the diff stats and fifty reviews of a pull request
 * that was merged eight months ago buys nothing.
 */
export const CENSUS_INDEX_QUERY = `
query CensusIndex($owner: String!, $name: String!, $first: Int!, $after: String) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    pullRequests(first: $first, after: $after, states: [OPEN, CLOSED, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes { number updatedAt }
    }
  }
}`;

/**
 * The index walk's declared cost.
 *
 * One connection — the outer `pullRequests`, with nothing nested inside — so
 * **one point**, whatever the page size. Measured 1, against 1 for a full page:
 * the saving it buys is response time, which is the limit that actually bites,
 * not points.
 */
export function thinCost(): number {
  return pointCost(1);
}

/**
 * `CENSUS_QUERY`'s declared cost at a given page size.
 *
 * `pullRequests` is one request; the nested `reviews` connection costs one per
 * node whatever `REVIEW_PAGE` is, because only the *enclosing* `first` counts.
 * 101 connections at `first: 100`, which rounds to **1** point, measured — and
 * is why a timed-out census page costs 11 rather than 115.
 */
export function censusCost(first: number): number {
  return pointCost(1 + first);
}

/**
 * Splits `owner/name` for the census query's two variables. Validated here, at
 * the sink, for the same reason `buildSearchQuery` validates: the halves reach a
 * query, and `owner/name/extra` would otherwise be split into an owner and a
 * `name/extra` that names nothing.
 */
export function splitRepo(repo: string): { owner: string; name: string } {
  if (!isValidRepo(repo)) {
    throw new Error(`not owner/name: ${JSON.stringify(repo)}`);
  }
  const slash = repo.indexOf("/");
  return { owner: repo.slice(0, slash), name: repo.slice(slash + 1) };
}
