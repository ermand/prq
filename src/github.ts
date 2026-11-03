/**
 * The scan: two searches against the GitHub GraphQL API, unioned.
 *
 * Two failure shapes are handled explicitly, both observed live (ticket 0001):
 * an over-budget query returns an **HTML** 502 that will not parse as JSON, and
 * a partially-resolved query returns HTTP 200 carrying `data` alongside a
 * per-field `errors[]` array.
 */

import {
  canonicalTime,
  normalize,
  safeUrl,
  sanitize,
  type PullRequest,
  type RawPullRequest,
} from "./domain";
import {
  MAX_PAGES as CENSUS_MAX_PAGES,
  PAGE_SIZE as CENSUS_PAGE_SIZE,
  SEARCH_CAP,
  toCount,
  toLogin,
  toPrState,
  toReviewAct,
  toTime,
  WATERMARK_MARGIN_MS,
  type CensusClient,
  type CensusPr,
  type CensusReview,
  type RepoCensus,
} from "./census";
import {
  buildCensusGroupSearch,
  buildCensusProbe,
  buildCensusSearch,
  buildSearchQuery,
  CENSUS_GROUP,
  CENSUS_GROUP_QUERY,
  CENSUS_QUERY,
  CENSUS_INDEX_QUERY,
  CENSUS_SEARCH_QUERY,
  censusCost,
  isValidRepo,
  pointCost,
  PROBE_BATCH,
  scanCost,
  SCAN_FILTERS,
  SCAN_QUERY,
  splitRepo,
  thinCost,
  type ScanFilter,
} from "./query";
import { pace } from "./pace";
import type { ProviderClient, ProviderScan } from "./providers";
import {
  attemptCost,
  classify,
  ForgeError,
  RETRY_POINT_BUDGET,
  retryDelay,
  type Observed,
  sleep,
  thinning,
} from "./throttle";
import {
  captureBody,
  captureSignals,
  NO_SIGNALS,
  recordTraffic,
  redact,
} from "./traffic";

const ENDPOINT = "https://api.github.com/graphql";
/**
 * Fifty, not a hundred, and the arithmetic is what decided it.
 *
 * `scanCost(50)` is **1** point and `scanCost(100)` is **2**, so a filter with
 * fifty or fewer results pays half at this size and a larger one pays exactly
 * the same over two pages. What a hundred bought was a 502: from 2026-09-25 on,
 * nearly every sync's `involves:@me` half timed out at `first: 100` after ~11s,
 * billed its declared 2 points plus GitHub's 10-point surcharge, and then
 * succeeded at 50 anyway. That was 1 request, ~11s and 12 points of every sync
 * spent learning the same thing again.
 *
 * What sets a page's time is how many pull requests are on it, not which fields
 * they carry. Measured 2026-11-03 on `involves:@me`, median of three: 25 per
 * page took 2.6s, 50 took 5.4s, 74 took 7.0s, and 100 timed out past 10s.
 * Dropping any single field from `PR_FIELDS` saved at most ~1.2s, inside the
 * ±1.5s noise; all the nested fields together were ~3.7s of the 5.4s. So more
 * open pull requests mean more pages, not slower ones. If a 502 comes back,
 * this constant is what to shrink, not the field list.
 */
const PAGE_SIZE = 50;
/**
 * Guards against an unexpectedly huge result set; the filters keep us far below.
 * 20 pages of 50 is the same 1000-result ceiling ten pages of 100 were.
 */
const MAX_PAGES = 20;
/** Rows per page of a grouped census search; see `readCensusGroup`. */
const GROUP_PAGE = 50;

export interface ScanResult {
  viewer: string;
  prs: PullRequest[];
  /** Non-empty when one of the two queries failed — the union is incomplete. */
  failures: string[];
  cost: number;
  remaining: number;
}

interface SearchResponse {
  rateLimit: { cost: number; remaining: number } | null;
  viewer: { login: string };
  search: {
    issueCount: number;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes: Array<RawPullRequest | Record<string, never>>;
  };
}

/**
 * A GitHub failure, with what kind of failure it was.
 *
 * `broken` by default, which is the safe default: it is the one class nothing
 * ever retries. Anything genuinely retryable is classified from the response, in
 * `attemptPost` below.
 */
export class GitHubError extends ForgeError {}

export async function githubToken(): Promise<string> {
  const fromEnv = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (fromEnv) return fromEnv;

  const proc = Bun.spawn(["gh", "auth", "token"], { stdout: "pipe", stderr: "pipe" });
  // stderr must be drained, not just piped: an unread pipe can block `exited`
  // once its buffer fills. It also carries the only useful diagnosis when the
  // token is expired, the keyring is locked, or GH_HOST is misconfigured.
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const token = out.trim();
  if (code !== 0 || !token) {
    const detail = err.trim();
    throw new GitHubError(
      `no GitHub token — run \`gh auth login\`, or set GITHUB_TOKEN${detail ? `\n  gh: ${detail}` : ""}`,
    );
  }
  return token;
}

/**
 * One HTTP round trip to GitHub, recorded whatever happens.
 *
 * Every failure leaves by the same door — `refuse`, which classifies it, writes
 * the row and throws a `GitHubError` carrying both the class and the wait the
 * response asked for. That is what lets `post` above decide between waiting,
 * giving up, and handing a thinner request back to the caller, without any of the
 * response shapes leaking out of here.
 *
 * `shape` is what the log needs and the query text cannot supply: the name of the
 * query and the points it declared before being sent.
 */
async function attemptPost<T>(
  token: string,
  query: string,
  variables: Record<string, string | number | null>,
  shape: { name: string; cost: number },
  attempt: number,
  signal?: AbortSignal,
): Promise<T> {
  // The choke point, and it is here rather than in the queue: nothing — queued or
  // interactive — can spend more than half of a provider's minute (`src/pace.ts`).
  //
  // Before the clock starts, and that ordering is load-bearing rather than tidy.
  // Timing from before the wait folds the wait into `ms`, and `ms` is what the
  // pacer reads: prq's own waiting would count as time spent on the forge, each
  // wait inflating the next. Measured on a 3-project census, where a 36s row was
  // mostly a pacing wait and the log read as 99% duty cycle when the real figure
  // was under half.
  await pace("github", signal);

  const at = new Date().toISOString();
  const started = performance.now();
  const common = {
    provider: "github",
    query: shape.name,
    cost: shape.cost,
    at,
    attempt,
  } as const;

  let response: Response;
  try {
    response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `bearer ${token}`,
        "content-type": "application/json",
        "user-agent": "prq",
      },
      body: JSON.stringify({ query, variables }),
      signal,
    });
  } catch (error) {
    // A request that never got a response is still traffic. Unrecorded, a reset
    // connection and a throttle are the same silence in the log. The caller's own
    // abort arrives here too, and is not the forge's fault.
    const cancelled = signal?.aborted === true;
    const detail = sanitize(error instanceof Error ? error.message : String(error));
    const failure = cancelled ? "cancelled" : classify({ provider: "github", status: null, signals: NO_SIGNALS });
    recordTraffic({
      ...common,
      ms: Math.round(performance.now() - started),
      status: null,
      failure,
      detail,
      body: null,
      signals: NO_SIGNALS,
    });
    if (cancelled) throw error;
    throw new GitHubError(detail, failure, retryDelay(failure, attempt, NO_SIGNALS));
  }

  const body = await response.text();
  const signals = captureSignals(response.headers);
  const observed = {
    ...common,
    ms: Math.round(performance.now() - started),
    status: response.status,
    signals,
  };
  /**
   * Records the failure, then fails. Redacted once, so the stored row and the
   * thrown message cannot disagree about the secret.
   */
  const refuse = (
    message: string,
    hints: Omit<Observed, "provider" | "status" | "signals"> = {},
  ): never => {
    const failure = classify({
      provider: "github",
      status: response.status,
      signals,
      ...hints,
    });
    const detail = redact(message, token);
    recordTraffic({ ...observed, failure, detail, body: captureBody(body, token) });
    throw new GitHubError(detail, failure, retryDelay(failure, attempt, signals));
  };

  if (!response.ok) {
    // 502 arrives as an HTML error page, so report the status rather than
    // trying to parse it. A 403 does not: it is REST-shaped JSON from Varnish,
    // which is why the body is captured above rather than read here.
    return refuse(
      response.status === 502 || response.status === 504
        ? `GitHub returned ${response.status} — the query exceeded its execution budget`
        : `GitHub returned ${response.status}`,
    );
  }

  let parsed: { data?: T; errors?: Array<{ message?: string; type?: string }> };
  try {
    parsed = JSON.parse(body);
  } catch {
    return refuse("GitHub returned a non-JSON body", { unparseable: true });
  }

  // HTTP 200 with a partial payload: surface it rather than rendering holes.
  if (parsed.errors?.length) {
    const first = parsed.errors[0];
    return refuse(
      `GitHub reported ${parsed.errors.length} error(s): ${first?.type ?? first?.message ?? "unknown"}`,
      {
        errors: parsed.errors,
        // `data: null` is not partial data, so it is not the timeout shape — and
        // on GitHub partial data with errors is not a timeout anyway.
        hasData: parsed.data !== undefined && parsed.data !== null,
      },
    );
  }
  if (!parsed.data) return refuse("GitHub returned no data");
  // The success is worth a row too, and nearly free: remaining-against-time is
  // what turns "we got throttled sometimes" into a curve.
  recordTraffic({ ...observed, failure: null, detail: null, body: null });
  return parsed.data;
}

/**
 * The one HTTP path to GitHub, with the only retries prq performs.
 *
 * Both the scan and the census go through it, so the failure shapes are handled
 * in exactly one place — and so is the decision not to make things worse. What it
 * will do: wait out a stated throttle inside `WAIT_CEILING_MS`, and back off
 * through a transient failure. What it deliberately will not do:
 *
 * - **Retry an execution-budget 502.** Measured: an identical query failed
 *   identically four times, 60s apart, while thinning it to `first: 25` returned
 *   200 in 5.88s. The class comes back to the caller, which owns the page size.
 * - **Retry a credential or a bad query.** Neither improves, and on GitLab the
 *   equivalent retry is billed to a bucket shared with every other tool.
 * - **Spend more than `RETRY_POINT_BUDGET` points trying.** A timed-out query is
 *   billed its declared cost plus ten, so a fat query degrades after one attempt
 *   while prq's cost-1 census page has room for all of them.
 * - **Sleep through a Ctrl-C.** The wait is abortable.
 */
async function post<T>(
  token: string,
  query: string,
  variables: Record<string, string | number | null>,
  shape: { name: string; cost: number },
  signal?: AbortSignal,
): Promise<T> {
  let spent = 0;
  for (let attempt = 1; ; attempt++) {
    try {
      return await attemptPost<T>(token, query, variables, shape, attempt, signal);
    } catch (error) {
      if (signal?.aborted === true) throw error;
      if (!(error instanceof GitHubError) || error.waitMs === null) throw error;
      spent += attemptCost("github", shape.cost);
      if (spent > RETRY_POINT_BUDGET) throw error;
      await sleep(error.waitMs, signal);
    }
  }
}

interface FilterResult {
  viewer: string;
  raw: RawPullRequest[];
  cost: number;
  remaining: number;
  /** Set when the connection had more results than we were willing to fetch. */
  truncated: { fetched: number; total: number } | null;
}

async function runFilter(
  token: string,
  repos: string[],
  filter: ScanFilter,
  signal?: AbortSignal,
): Promise<FilterResult> {
  const q = buildSearchQuery(repos, filter);
  const raw: RawPullRequest[] = [];
  let after: string | null = null;
  let viewer = "";
  let cost = 0;
  let remaining = Number.POSITIVE_INFINITY;
  let total = 0;
  let truncated: FilterResult["truncated"] = null;
  // The scan page is the heavier of the two queries — 101 connections at
  // `first: 50` — so it is the one most likely to be asked for less.
  let size = PAGE_SIZE;

  for (let page = 0; page < MAX_PAGES; page++) {
    // Annotated, not inferred. `after` is reassigned from this very response, so
    // the object literal's contextual type makes the compiler chase `data` ->
    // `endCursor` -> `after` -> `data` and give up with an implicit `any`
    // (TS7022). The annotation cuts the cycle; a declared type on `after` does
    // not, because the literal is typed from its narrowed type.
    const thinned: { page: SearchResponse; first: number } = await thinning(size, (first) =>
      post<SearchResponse>(
        token,
        SCAN_QUERY,
        { q, first, after },
        { name: "scan", cost: scanCost(first) },
        signal,
      ),
    );
    size = thinned.first;
    const data = thinned.page;
    viewer = data.viewer.login;
    total = data.search.issueCount;
    cost += data.rateLimit?.cost ?? 0;
    remaining = Math.min(remaining, data.rateLimit?.remaining ?? Number.POSITIVE_INFINITY);
    // Search returns a union; non-PR nodes come back as empty objects.
    raw.push(...data.search.nodes.filter((n): n is RawPullRequest => "id" in n));

    const { hasNextPage, endCursor } = data.search.pageInfo;
    // A null cursor with hasNextPage set would send `after` back to null and
    // re-fetch page one forever. Treat a missing cursor as the end.
    if (!hasNextPage || !endCursor) break;
    after = endCursor;

    if (page === MAX_PAGES - 1) {
      // Stopping here is a truncation, and it must be reported: otherwise a
      // clipped union is cached as a complete scan for the whole TTL.
      truncated = { fetched: raw.length, total };
    }
  }

  return { viewer, raw, cost, remaining, truncated };
}

/**
 * Runs both halves in parallel and unions them by node id. A PR matching both
 * filters — one you authored and were then asked to review — appears once.
 */
export async function scan(
  repos: string[],
  token: string,
  signal?: AbortSignal,
): Promise<ScanResult> {
  const settled = await Promise.allSettled(
    SCAN_FILTERS.map((filter) => runFilter(token, repos, filter, signal)),
  );

  const failures: string[] = [];
  const rejections: string[] = [];
  const byId = new Map<string, RawPullRequest>();
  let viewer = "";
  let cost = 0;
  let remaining = Number.POSITIVE_INFINITY;

  settled.forEach((outcome, index) => {
    if (outcome.status === "rejected") {
      // GraphQL error text is server-supplied and reaches the terminal, so it
      // is sanitised like any other remote string.
      const message = sanitize(
        `${SCAN_FILTERS[index]}: ${outcome.reason?.message ?? outcome.reason}`,
      );
      rejections.push(message);
      failures.push(message);
      return;
    }
    viewer = outcome.value.viewer || viewer;
    cost += outcome.value.cost;
    // The budget is the smallest of the two, not the last one seen — and `||`
    // would discard a legitimate zero, the value that matters most.
    remaining = Math.min(remaining, outcome.value.remaining);
    if (outcome.value.truncated) {
      const { fetched, total } = outcome.value.truncated;
      failures.push(
        `${SCAN_FILTERS[index]}: truncated at ${fetched} of ${total} results`,
      );
    }
    for (const pr of outcome.value.raw) byId.set(pr.id, pr);
  });

  // Only a total rejection is fatal. Truncation is a failure to report, not a
  // reason to discard the results we do have.
  if (rejections.length === SCAN_FILTERS.length) {
    throw new GitHubError(rejections.join("; "));
  }

  return {
    viewer,
    prs: [...byId.values()].map((pr) => normalize(pr, viewer)),
    failures,
    cost,
    remaining: Number.isFinite(remaining) ? remaining : 0,
  };
}

/** The GitHub half of the provider seam. `scan` above stays the implementation. */
export const github: ProviderClient = {
  provider: "github",
  token: githubToken,
  async scan(projects, token, signal): Promise<ProviderScan> {
    if (projects.length === 0) return { rows: [], failed: [], viewer: "" };
    const result = await scan(projects, token, signal);
    return { rows: result.prs, failed: result.failures, viewer: result.viewer };
  },
};

/**
 * The census: one repository walked whole, every state, newest first.
 *
 * Shapes worth knowing before reading the walk. `repository` comes back **null**
 * for a repo that was renamed, made private or deleted, and it arrives as a
 * clean HTTP 200 — indistinguishable from success unless it is checked. And a
 * census failure must not be fatal: the caller is walking a configured list, so
 * one unreadable repo is a `failed` row, not an aborted run.
 */
interface RawCensusReview {
  state?: string | null;
  submittedAt?: string | null;
  author?: { login?: string | null } | null;
}

interface RawCensusPr {
  number?: number;
  title?: string;
  url?: string;
  state?: string;
  isDraft?: boolean;
  createdAt?: string;
  updatedAt?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  author?: { login?: string | null } | null;
  mergedBy?: { login?: string | null } | null;
  reviews?: { nodes?: Array<RawCensusReview | null> | null } | null;
}

interface CensusResponse {
  rateLimit: { cost: number; remaining: number } | null;
  repository: {
    pullRequests: {
      totalCount: number;
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes?: Array<RawCensusPr | null> | null;
    };
  } | null;
}

interface CensusSearchResponse {
  rateLimit: { cost: number; remaining: number } | null;
  search: {
    /** Total matches, which is how the 1000-result cap is detected up front. */
    issueCount: number;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes?: Array<RawCensusPr | Record<string, never> | null> | null;
  };
}

interface RawGroupedPr extends RawCensusPr {
  repository?: { nameWithOwner?: string | null } | null;
}

interface CensusGroupResponse {
  rateLimit: { cost: number; remaining: number } | null;
  search: {
    issueCount: number;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
    nodes?: Array<RawGroupedPr | Record<string, never> | null> | null;
  };
}

/**
 * One `r<i>` alias per project probed. `rateLimit` rides beside them and is not
 * read here: the transport has already logged it.
 */
type CensusProbeResponse = Record<
  string,
  { pullRequests?: { nodes?: Array<{ updatedAt?: string | null } | null> | null } | null } | null
>;

interface CensusIndexResponse {
  rateLimit: { cost: number; remaining: number } | null;
  repository: {
    pullRequests: {
      totalCount: number;
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes?: Array<{ number?: number; updatedAt?: string | null } | null> | null;
    };
  } | null;
}

function toCensusPr(repo: string, node: RawCensusPr): CensusPr {
  const state = toPrState(node.state);
  return {
    provider: "github",
    repo,
    number: toCount(node.number),
    state,
    draft: node.isDraft === true,
    title: typeof node.title === "string" ? sanitize(node.title) : "",
    url: safeUrl(node.url),
    author: toLogin(node.author?.login),
    createdAt: toTime(node.createdAt) ?? "",
    updatedAt: toTime(node.updatedAt) ?? "",
    mergedAt: toTime(node.mergedAt),
    closedAt: toTime(node.closedAt),
    additions: toCount(node.additions),
    deletions: toCount(node.deletions),
    files: toCount(node.changedFiles),
    // The contract is "empty unless merged", so the field is read only when the
    // state agrees — a merger on a non-merged row would misreport who shipped it.
    mergedBy: state === "merged" ? toLogin(node.mergedBy?.login) : "",
  };
}

function collectReviews(repo: string, number: number, node: RawCensusPr): CensusReview[] {
  const out: CensusReview[] = [];
  for (const review of node.reviews?.nodes ?? []) {
    if (!review) continue;
    const act = toReviewAct(review.state);
    // PENDING is an unsubmitted draft review, visible only to its author. It is
    // not an act, and counting it would credit a review nobody ever received.
    if (act === null) continue;
    out.push({
      provider: "github",
      repo,
      number,
      reviewer: toLogin(review.author?.login),
      act,
      // Real on GitHub, which is why `reviewPrecision` is exact here.
      at: toTime(review.submittedAt),
    });
  }
  return out;
}

/**
 * A refusal, which is a contract and not merely an early return: no rows, no
 * reviews, `truncated` false, nothing trusted, and a message that has crossed
 * the trust boundary — server error text ends up in the terminal like any other
 * remote string.
 *
 * `scope: "full"` on a refusal is not a claim about coverage: there are no rows
 * to merge or replace, and `writeCensus` stops at `failed` before it reads it.
 */
function refused(repo: string, failed: string): RepoCensus {
  return {
    provider: "github",
    repo,
    prs: [],
    reviews: [],
    scope: "full",
    through: null,
    reviewPrecision: "exact",
    failed: sanitize(failed),
    truncated: false,
  };
}

/**
 * The instant a walk that began at `startedAt` may be trusted through.
 *
 * Taken from the *start* of the walk rather than its end, because a pull request
 * updated while a two-minute walk was in flight may already have been paged
 * past. Less `WATERMARK_MARGIN_MS` again, for the review-burst lag ticket 0024
 * measured.
 */
function trustedThrough(startedAt: number): string {
  return new Date(startedAt - WATERMARK_MARGIN_MS).toISOString();
}

/**
 * Everything in one project that moved since `floor`, in as few requests as the
 * result set allows.
 *
 * One `search` at cost 1 against 27 points for the full walk, measured. Returns
 * null — rather than throwing or returning a prefix — when the project moved
 * more than `search` will page through, because that is not a failure: it is a
 * project this walk cannot read, and the caller's answer is to walk it whole.
 */
async function searchCensus(
  repo: string,
  token: string,
  floor: string,
  signal?: AbortSignal,
): Promise<{ prs: CensusPr[]; reviews: CensusReview[] } | null> {
  const prs: CensusPr[] = [];
  const reviews: CensusReview[] = [];
  const q = buildCensusSearch(repo, floor);
  let after: string | null = null;

  // Held across pages: a project that needed a smaller page once will need it
  // again, and re-learning that costs eleven points every time.
  let size = CENSUS_PAGE_SIZE;

  for (let page = 0; page < CENSUS_MAX_PAGES; page++) {
    signal?.throwIfAborted();

    // Annotated for the same reason the walks below are: `after` is reassigned
    // from this response and closes a reference cycle the compiler gives up on.
    const thinned: { page: CensusSearchResponse; first: number } = await thinning(
      size,
      (first) =>
        post<CensusSearchResponse>(
          token,
          CENSUS_SEARCH_QUERY,
          { q, first, after },
          // Same connection arithmetic as the full page — one outer connection
          // plus the nested reviews — so the same declared cost.
          { name: "census-search", cost: censusCost(first) },
          signal,
        ),
    );
    size = thinned.first;
    const data = thinned.page;
    // Checked on the first page, before any of it is believed: past the cap the
    // tail is unreachable, and a merged prefix would look like a complete delta.
    if (page === 0 && data.search.issueCount > SEARCH_CAP) return null;

    for (const node of data.search.nodes ?? []) {
      // Search returns a union; a non-PullRequest node arrives as an empty
      // object, and `is:pr` means there should not be one.
      if (!node || !("number" in node)) continue;
      const pr = toCensusPr(repo, node);
      prs.push(pr);
      reviews.push(...collectReviews(repo, pr.number, node));
    }

    const { hasNextPage, endCursor } = data.search.pageInfo;
    if (!hasNextPage || !endCursor) return { prs, reviews };
    after = endCursor;
  }
  // Unreachable while SEARCH_CAP is below CENSUS_MAX_PAGES pages, and a walk
  // that gets here has no business claiming it read the whole delta.
  return null;
}

/**
 * Walks one repository whole: every pull request, every state, newest updated
 * first, until the connection or the paging ceiling ends it.
 */
async function fullCensus(
  repo: string,
  token: string,
  signal?: AbortSignal,
): Promise<{ prs: CensusPr[]; reviews: CensusReview[]; truncated: boolean }> {
  const prs: CensusPr[] = [];
  const reviews: CensusReview[] = [];
  const { owner, name } = splitRepo(repo);
  let after: string | null = null;

  // Held across pages, as in the search walk above.
  let size = CENSUS_PAGE_SIZE;

  for (let page = 0; page < CENSUS_MAX_PAGES; page++) {
    // Checked between pages, not only inside `fetch`: the largest repo is 34
    // requests, and a Ctrl-C must not wait for the rest of them.
    signal?.throwIfAborted();

    // Annotated for the same reason as the scan walk above: `after` closes a
    // reference cycle the compiler will not resolve on its own.
    const thinned: { page: CensusResponse; first: number } = await thinning(size, (first) =>
      post<CensusResponse>(
        token,
        CENSUS_QUERY,
        { owner, name, first, after },
        { name: "census", cost: censusCost(first) },
        signal,
      ),
    );
    size = thinned.first;
    const data = thinned.page;
    const connection = data.repository?.pullRequests;
    if (!connection) {
      throw new GitHubError(
        `GitHub returned no repository — ${repo} is private, renamed or gone`,
      );
    }

    for (const node of connection.nodes ?? []) {
      if (!node) continue;
      const pr = toCensusPr(repo, node);
      prs.push(pr);
      reviews.push(...collectReviews(repo, pr.number, node));
    }

    const { hasNextPage, endCursor } = connection.pageInfo;
    // A null cursor with hasNextPage set would send `after` back to null and
    // re-fetch page one forever. Treat a missing cursor as the end.
    if (!hasNextPage || !endCursor) break;
    if (page === CENSUS_MAX_PAGES - 1) {
      // Say so rather than returning a prefix dressed as a whole history.
      return { prs, reviews, truncated: true };
    }
    after = endCursor;
  }
  return { prs, reviews, truncated: false };
}

/**
 * Reads one repository, incrementally when it can and wholly when it must.
 *
 * With a watermark this is **one request at cost 1** for a project that moved
 * less than a page — against ~34 requests and 27 points for the walk it
 * replaces, measured. Two things make it sound rather than merely cheap: the
 * result is marked `incremental`, so the store merges instead of replacing and
 * cannot delete the history the search never asked for; and a project that moved
 * past `SEARCH_CAP` falls back to the full walk instead of returning a prefix.
 *
 * Rows are discarded on failure rather than returned as a partial census. A
 * prefix that looks whole is the one outcome that would poison the store, since
 * a `full` census replaces a repo's history wholesale.
 */
export async function readRepoCensus(
  repo: string,
  token: string,
  since: string | null,
  signal?: AbortSignal,
): Promise<RepoCensus> {
  const startedAt = Date.now();
  try {
    // Canonicalised for the same reason `canonicalTime` exists: an offset-bearing
    // watermark is a different instant from the one its digits suggest, and this
    // one reaches a search qualifier.
    const floor = since === null || since === "" ? null : canonicalTime(since);
    const delta = floor === null ? null : await searchCensus(repo, token, floor, signal);
    if (delta !== null) {
      return {
        provider: "github",
        repo,
        prs: delta.prs,
        reviews: delta.reviews,
        scope: "incremental",
        through: trustedThrough(startedAt),
        reviewPrecision: "exact",
        failed: null,
        truncated: false,
      };
    }

    const whole = await fullCensus(repo, token, signal);
    return {
      provider: "github",
      repo,
      prs: whole.prs,
      reviews: whole.reviews,
      scope: "full",
      // A prefix earns no trust: the next run must not treat the gap as read.
      through: whole.truncated ? null : trustedThrough(startedAt),
      reviewPrecision: "exact",
      failed: null,
      truncated: whole.truncated,
    };
  } catch (error) {
    return refused(repo, error instanceof Error ? error.message : String(error));
  }
}

/** What one project's index walk found, or null when it could not be trusted. */
export interface RepoIndex {
  repo: string;
  /** Every pull request number the project has, in the order the walk saw them. */
  numbers: number[];
}

/**
 * Every pull request number one project has, and nothing else.
 *
 * The cheap half of a reconciliation: knowing which numbers still exist is the
 * one thing a watermark-bounded read cannot tell you, and it is also the one
 * thing that does not need a payload. Measured at **0.66s per page against
 * 4.43s** for the same page carrying titles, diff stats and fifty reviews each.
 *
 * Returns null rather than a prefix when the walk hits the paging ceiling: a
 * partial list of numbers would make every unlisted pull request look deleted,
 * which is the one mistake that loses real history.
 */
export async function indexRepoCensus(
  repo: string,
  token: string,
  signal?: AbortSignal,
): Promise<RepoIndex | null> {
  const { owner, name } = splitRepo(repo);
  const numbers: number[] = [];
  let after: string | null = null;
  let size = CENSUS_PAGE_SIZE;

  for (let page = 0; page < CENSUS_MAX_PAGES; page++) {
    signal?.throwIfAborted();
    const thinned: { page: CensusIndexResponse; first: number } = await thinning(size, (first) =>
      post<CensusIndexResponse>(
        token,
        CENSUS_INDEX_QUERY,
        { owner, name, first, after },
        { name: "census-index", cost: thinCost() },
        signal,
      ),
    );
    size = thinned.first;
    const connection = thinned.page.repository?.pullRequests;
    if (!connection) {
      throw new GitHubError(
        `GitHub returned no repository — ${repo} is private, renamed or gone`,
      );
    }
    for (const node of connection.nodes ?? []) {
      const number = toCount(node?.number);
      if (number > 0) numbers.push(number);
    }
    const { hasNextPage, endCursor } = connection.pageInfo;
    if (!hasNextPage || !endCursor) return { repo, numbers };
    if (page === CENSUS_MAX_PAGES - 1) return null;
    after = endCursor;
  }
  return null;
}

/**
 * How recently each project moved, in one request per hundred projects.
 *
 * This is the cheapest question in the tool: **cost 1 and 2.8–4.7s across 57
 * repositories**, measured. A project whose pull requests have all been merged
 * and untouched for months has nothing to say, and comparing this answer against
 * its watermark is what keeps it from being asked.
 *
 * It answers with the newest instant per project rather than a bare set, so the
 * caller compares against **each project's own** watermark. A project with no
 * pull requests at all is absent, and so is never read.
 */
export async function probeMoved(
  repos: string[],
  token: string,
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  const latest: Record<string, string> = {};
  for (let start = 0; start < repos.length; start += PROBE_BATCH) {
    signal?.throwIfAborted();
    const batch = repos.slice(start, start + PROBE_BATCH);
    const { query, variables } = buildCensusProbe(batch);
    const data = await post<CensusProbeResponse>(
      token,
      query,
      variables,
      // One `pullRequests(first: 1)` connection per project.
      { name: "census-probe", cost: pointCost(batch.length) },
      signal,
    );
    batch.forEach((repo, i) => {
      const at = toTime(data[`r${i}`]?.pullRequests?.nodes?.[0]?.updatedAt);
      if (at !== null) latest[repo] = at;
    });
  }
  return latest;
}

/**
 * Several projects' incremental reads in one search, each against its own
 * watermark, dealt back out per project.
 *
 * The steady-state census asks only the projects the probe named, but it used
 * to ask them one at a time: on 2026-11-03, 20 movers were 20 searches of one
 * page each, ~1s apiece plus a 29s pacing wait. Together they returned under
 * one page. Every member is answered exactly as its own `readRepoCensus` would
 * have answered it — same rows, `scope: "incremental"`, same `through` — so
 * the store cannot tell the difference.
 *
 * Returns null rather than guessing in the two cases where the group cannot
 * be read soundly as one. Past `SEARCH_CAP`, the tail is unreachable. A row
 * whose repository matches no member means a rename or a transfer, and it
 * cannot be dealt to anyone. In both, the caller reads each member on its own,
 * and those reads have their own fallbacks.
 *
 * A transport failure fails every member, as it would have failed each of
 * them alone; the rows are discarded rather than returned as a partial delta.
 */
export async function readCensusGroup(
  members: Array<{ repo: string; since: string }>,
  token: string,
  signal?: AbortSignal,
): Promise<RepoCensus[] | null> {
  const startedAt = Date.now();
  // GitHub answers with its own casing of the path, which need not be the
  // configured one; paths are case-insensitive on GitHub.
  const slot = new Map(members.map((m, i) => [m.repo.toLowerCase(), i]));
  const found = members.map(() => ({ prs: [] as CensusPr[], reviews: [] as CensusReview[] }));
  try {
    const q = buildCensusGroupSearch(
      members.map(({ repo, since }) => ({ repo, since: canonicalTime(since) })),
    );
    let after: string | null = null;
    // Fifty, not the hundred a single project's search takes. A group's pages
    // come back full of busy projects, and measured live, two pages of 100
    // took 7.7s and 9.6s against GitHub's ~10s ceiling. A 502 there is billed
    // 11 points and the ten seconds, while fifty still costs 1 point a page.
    let size = GROUP_PAGE;
    for (let page = 0; ; page++) {
      if (page === CENSUS_MAX_PAGES) return null;
      signal?.throwIfAborted();
      const thinned: { page: CensusGroupResponse; first: number } = await thinning(size, (first) =>
        post<CensusGroupResponse>(
          token,
          CENSUS_GROUP_QUERY,
          { q, first, after },
          { name: "census-group", cost: censusCost(first) },
          signal,
        ),
      );
      size = thinned.first;
      const data = thinned.page;
      if (page === 0 && data.search.issueCount > SEARCH_CAP) return null;

      for (const node of data.search.nodes ?? []) {
        if (!node || !("number" in node)) continue;
        const i = slot.get((node.repository?.nameWithOwner ?? "").toLowerCase());
        if (i === undefined) return null;
        const repo = members[i]!.repo;
        const pr = toCensusPr(repo, node);
        found[i]!.prs.push(pr);
        found[i]!.reviews.push(...collectReviews(repo, pr.number, node));
      }

      const { hasNextPage, endCursor } = data.search.pageInfo;
      if (!hasNextPage || !endCursor) break;
      after = endCursor;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return members.map(({ repo }) => refused(repo, message));
  }
  const through = trustedThrough(startedAt);
  return members.map(({ repo }, i) => ({
    provider: "github",
    repo,
    prs: found[i]!.prs,
    reviews: found[i]!.reviews,
    scope: "incremental",
    through,
    reviewPrecision: "exact",
    failed: null,
    truncated: false,
  }));
}

/** The GitHub half of the census seam. */
export const githubCensus: CensusClient = {
  async censusRepo(repo, since, signal): Promise<RepoCensus> {
    // Before the token, deliberately: an unvalidated repo reaches a query, and
    // there is no sense spawning `gh auth token` for a name we will refuse.
    if (!isValidRepo(repo)) return refused(repo, `not owner/name: ${JSON.stringify(repo)}`);
    return readRepoCensus(repo, await githubToken(), since, signal);
  },
  async censusGroup(members, signal): Promise<Array<RepoCensus | null>> {
    const out: Array<RepoCensus | null> = [];
    let token: string | null = null;
    for (let start = 0; start < members.length; start += CENSUS_GROUP) {
      const chunk = members.slice(start, start + CENSUS_GROUP);
      // A group of one is just that project's own read, and an invalid path is
      // refused by its own read with its own message.
      if (chunk.length < 2 || chunk.some(({ repo }) => !isValidRepo(repo))) {
        out.push(...chunk.map(() => null));
        continue;
      }
      token ??= await githubToken();
      out.push(...((await readCensusGroup(chunk, token, signal)) ?? chunk.map(() => null)));
    }
    return out;
  },
};
