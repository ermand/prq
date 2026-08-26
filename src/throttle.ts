/**
 * What a forge failure *is*, and what may be done about it.
 *
 * `post()` used to collapse every remote failure into one of four strings, which
 * is why the throttle the driver hit left no usable trace and why nothing could
 * respond to it. Ticket 0027 made failures observable; this is ticket 0030,
 * which makes them **distinguishable**, because the four things a client might
 * do — wait, ask for less, give up, or report — are decided by which failure it
 * is and by nothing else.
 *
 * Six classes, and the collapse is deliberate:
 *
 * - **`throttled`** — the provider wants everybody to slow down. Primary budget
 *   and secondary limit are *one* class, not two: GitHub documents 403 and 429
 *   interchangeably for both, and the only thing a client does differently is
 *   wait a different number of seconds, which comes off the response.
 * - **`too-fat`** — the request asked for more than the provider will compute.
 *   A property of the *request*, so waiting cannot help and asking for less
 *   always can: measured, `first: 100 → 25` turned a 502 into a 5.88s success.
 * - **`denied`** — the credential is expired, revoked, or was never allowed.
 *   Retrying is pointless, and on GitLab it is worse than pointless: a dead
 *   token's 401 is billed to the 500/min unauthenticated per-IP bucket shared
 *   with `gh`, `glab` and every other tool on the machine.
 * - **`transient`** — the request never really happened. A reset connection, a
 *   DNS failure, GitLab's 503 from Gitaly exhaustion — the one class 0025 found
 *   to be cleanly retryable, a clean 200 eight seconds later.
 * - **`broken`** — prq asked a question the forge refused to answer: a
 *   validation error, a renamed field, a schema change. No amount of retrying
 *   fixes a bad query, and pretending otherwise burns budget on every page.
 * - **`cancelled`** — the driver pressed Ctrl-C. Not a failure of the forge, and
 *   never retried.
 *
 * The costs behind the policy below were measured in tickets 0023 and 0025, and
 * they are asymmetric between providers: **GitHub bills a timed-out query its
 * declared cost plus ten points** with zero bytes returned, while GitLab charges
 * a flat one request whatever happens. So the retry *policy* is shared and the
 * price of an attempt is not.
 */

import type { Provider } from "./domain";
import type { ForgeSignals } from "./traffic";

export type FailureClass =
  | "throttled"
  | "too-fat"
  | "denied"
  | "transient"
  | "broken"
  | "cancelled";

/**
 * An error that knows what kind of failure it was.
 *
 * `broken` by default because it is the one class nothing retries: a failure
 * nobody classified must not be mistaken for one worth trying again.
 */
export class ForgeError extends Error {
  constructor(
    message: string,
    readonly failure: FailureClass = "broken",
    /** How long to wait before trying again, or null to stop trying. */
    readonly waitMs: number | null = null,
  ) {
    super(message);
  }
}

/** Everything a classification needs, all of it already captured for the log. */
export interface Observed {
  provider: Provider;
  /** Null when there was no HTTP response at all. */
  status: number | null;
  signals: ForgeSignals;
  /** The GraphQL errors, when the body parsed as a GraphQL response. */
  errors?: Array<{ message?: string; type?: string; code?: string }>;
  /**
   * Whether the parsed body carried usable data alongside its errors. GitLab's
   * discriminator: partial data plus errors is a server-side timeout, no data at
   * all is a rejection. `data: null` is not partial data.
   */
  hasData?: boolean;
  /**
   * The body did not parse at all. Set apart from every other shape because it
   * usually means prq was not talking to the forge: a captive portal, a corporate
   * middlebox, a proxy error page. Those clear up on their own, so it is the one
   * unparseable case worth trying again.
   */
  unparseable?: boolean;
}

/**
 * A query too heavy to compute, in the words each provider uses for it.
 *
 * GitHub says so with an error type — `MAX_NODE_LIMIT_EXCEEDED` captured live,
 * `RESOURCE_LIMITS_EXCEEDED` on the timeout path; GitLab says so in prose, with
 * the score and the ceiling in the message. Matched on the word rather than on
 * the whole string, which is remote text and not a contract.
 */
const TOO_FAT_TYPE = /MAX_NODE_LIMIT_EXCEEDED|RESOURCE_LIMIT|TOO_COMPLEX/i;
const TOO_FAT_MESSAGE = /complexity|too complex|node limit|timeout|timed out/i;

/** GitHub's own name for a rate limit, when it uses the GraphQL error channel. */
const RATE_LIMITED = /RATE_LIMIT/i;

/**
 * Which of the six a response is.
 *
 * Status alone cannot do this and the research says so: `retry-after` appeared on
 * none of seven live GitHub failure shapes, a 403 rate limit carries a
 * *degenerate* header set reading `limit 0, used 0, remaining 0`, and a GitLab
 * complexity rejection and a GitLab server-side timeout are both HTTP 200.
 */
export function classify(observed: Observed): FailureClass {
  const { provider, status, signals, errors, hasData } = observed;
  if (status === null) return "transient";

  // HTTP 200 carrying `errors[]`. Both providers use this channel, and it is the
  // only place a *successful* status can still be a failure.
  if (status === 200) {
    // Not the forge's answer at all — a laptop on an airport network. Worth
    // another go, unlike anything else that arrives as a 200.
    if (observed.unparseable === true) return "transient";
    const first = errors?.[0];
    const type = first?.type ?? first?.code ?? "";
    const message = first?.message ?? "";
    if (RATE_LIMITED.test(type)) return "throttled";
    if (TOO_FAT_TYPE.test(type) || TOO_FAT_MESSAGE.test(message)) return "too-fat";
    // Partial data beside errors means "timed out, here is what I had" — **on
    // GitLab**, where it was measured at ~30s against a rejection's 34ms. It
    // means nothing of the sort on GitHub, which answers a missing repository
    // with `data: { repository: null }` and a `NOT_FOUND` error: measured live
    // 2026-08-26, where reading it as "too heavy" made the walk halve its page
    // three times over a repository that simply does not exist.
    if (provider === "gitlab" && hasData === true) return "too-fat";
    // A question prq should stop asking: a renamed field, a repository that is
    // gone. Retrying cannot help and every attempt is billed.
    return "broken";
  }

  // Execution budget. GitHub's is an HTML 502 or 504 at ~10.7s; it is emphatically
  // not a clock and not a rate limit, so it must never reach the backoff path.
  if (status === 502 || status === 504) return "too-fat";

  if (status === 429) return "throttled";
  if (status === 401) return "denied";
  if (status === 403) {
    // The fork in the road. A throttle's 403 states a budget — degenerately, all
    // zeroes — or asks for a wait; a permissions 403 states neither. Reading a
    // permissions failure as a throttle would sleep and then fail anyway; reading
    // a throttle as a permissions failure would hammer straight through it.
    const throttle = signals.retryAfter !== null || signals.remaining === 0;
    return throttle ? "throttled" : "denied";
  }
  // GitLab's 503 is Gitaly exhaustion and the only status either provider was
  // measured to recover from cleanly. 500 and 504-adjacent 5xx are the same
  // shape: the request did not really happen.
  if (status >= 500) return "transient";
  // A 404 on a project, a 422 on a query, an unexpected 3xx. None of them
  // improves on a second try.
  return "broken";
}

/**
 * The longest a caller will sleep for a throttle before reporting it instead.
 *
 * One rule, and it is deliberately short: **if the provider says wait this long
 * or less, wait; otherwise say so and stop.** A GitHub primary budget resets on
 * the hour and a secondary limit asks for a minute, so obeying a stated reset
 * would park `prq census` with no output — and a silent pause is
 * indistinguishable from a hang. Reporting is cheap now that the census is
 * incremental: a run that stops early loses nothing but the rest of the run, and
 * the next one resumes from the same watermark.
 *
 * A drainer with nobody watching is exactly the caller that *should* wait for
 * minutes, and it does not exist yet (ticket 0031). When it does, this ceiling is
 * the thing it raises.
 */
export const WAIT_CEILING_MS = 15_000;

/** Attempts in total, first one included. */
export const MAX_ATTEMPTS = 3;

/** First transient backoff. Doubles per attempt, plus jitter. */
const BACKOFF_BASE_MS = 500;

/** Spread, so two walks that fail together do not come back together. */
const JITTER_MS = 250;

/**
 * What a throttle that named no interval is treated as asking for.
 *
 * GitHub's documented minimum for a secondary limit is one minute, and that is
 * past the ceiling above — which is the point. A throttle with no stated interval
 * is **reported, never guessed at**: sleeping on a number nobody sent is how a
 * client ends up hammering a wall it cannot see, and 0023 measured that the
 * binding limit is invisible.
 */
const THROTTLE_UNSTATED_MS = 60_000;

/**
 * The points a single request may burn on retries before it degrades instead.
 *
 * Denominated in points rather than attempts, because that is the thing that runs
 * out: GitHub charges a timed-out query its declared cost **plus ten**, so three
 * attempts at a 105-point query cost 345 of an hourly 5,000 while three attempts
 * at prq's cost-1 census page cost 33. The budget makes the fat query degrade and
 * leaves the cheap one alone, with no per-query tuning.
 */
export const RETRY_POINT_BUDGET = 40;

/** What a failed attempt cost, including GitHub's surcharge for failing. */
export function attemptCost(provider: Provider, declared: number | null): number {
  // GitLab bills one request whatever the outcome, so an attempt there is not
  // denominated in points at all.
  if (provider === "gitlab" || declared === null) return 0;
  return declared + 10;
}

/**
 * How long to wait before trying again, or null to stop.
 *
 * `attempt` is the number of the attempt that just failed, 1-based. The interval
 * comes off the response wherever the provider stated one: `retry-after` first —
 * seconds, or an HTTP date — then `x-ratelimit-reset`/`ratelimit-reset`, which
 * both providers give as epoch seconds.
 */
export function retryDelay(
  failure: FailureClass,
  attempt: number,
  signals: ForgeSignals,
  now = Date.now(),
): number | null {
  if (attempt >= MAX_ATTEMPTS) return null;
  switch (failure) {
    case "transient":
      return BACKOFF_BASE_MS * 2 ** (attempt - 1) + Math.floor(Math.random() * JITTER_MS);
    case "throttled": {
      const stated = statedWait(signals, now);
      // Beyond the ceiling this is not a pause, it is a hang. Report instead.
      return stated > WAIT_CEILING_MS ? null : stated;
    }
    case "too-fat":
      // Never, and this is the sharpest measurement behind the whole file: an
      // identical query 502'd identically four times, 60s apart, while the same
      // query at `first: 25` returned 200 in 5.88s. Waiting is useless and it is
      // billed at declared cost plus ten a go. The class goes back to the caller,
      // which is the only layer that owns a page size.
      return null;
    case "denied":
    case "broken":
    case "cancelled":
      return null;
  }
}

/** The wait a response asked for, or the default when it asked for nothing. */
function statedWait(signals: ForgeSignals, now: number): number {
  const after = signals.retryAfter;
  if (after !== null) {
    const seconds = Number(after.trim());
    if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
    const date = Date.parse(after);
    if (!Number.isNaN(date)) return Math.max(0, date - now);
  }
  const reset = signals.headers["x-ratelimit-reset"] ?? signals.headers["ratelimit-reset"];
  if (reset !== undefined) {
    const epoch = Number(reset.trim());
    // Epoch seconds, both providers. A reset already in the past means the
    // window has rolled and the next attempt is free to go straight away.
    if (Number.isFinite(epoch)) return Math.max(0, epoch * 1000 - now);
  }
  return THROTTLE_UNSTATED_MS;
}

/**
 * Sleeps, and gives up the moment the caller does.
 *
 * A Ctrl-C during a thirty-second wait has to be immediate. Deferring it to the
 * end of the sleep is the difference between a responsive command and one that
 * ignores you, and the census already checks the signal between pages.
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  // Always a rejected promise, never a synchronous throw: a caller awaiting a
  // wait should not have to guard the call site as well as the await.
  if (signal?.aborted === true) return Promise.reject(signal.reason);
  if (ms <= 0) return Promise.resolve();
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", onAbort);
    resolve();
  }, ms);
  function onAbort(): void {
    clearTimeout(timer);
    reject(signal?.reason);
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  return promise;
}

/**
 * The smallest page worth asking for.
 *
 * 25 is the size ticket 0023 measured working — `first: 100 → 25` turned a
 * reliable 502 into a 5.88s success on the same query and repository. Below it
 * the page is no longer the problem: a project that cannot answer 25 nodes needs
 * a thinner *field set*, which is a different decision and is still open on the
 * map.
 */
export const MIN_PAGE = 25;

/**
 * Runs one page, asking for less each time the provider says the query was too
 * heavy, and gives back the size that worked.
 *
 * This is the whole response to `too-fat`, and it lives here rather than in the
 * transport because the transport does not own a page size — the walk does.
 * Halving is not a tuning knob: it cuts the *probability* of the next failure and
 * the *cost* of one linearly, so it is strictly correct with no judgement
 * required. The caller keeps the returned size for its later pages, because a
 * project that needed 25 once will need it again, and paying the 502 on every
 * page costs eleven points a time.
 */
export async function thinning<T>(
  first: number,
  fetchPage: (first: number) => Promise<T>,
): Promise<{ page: T; first: number }> {
  let size = first;
  for (;;) {
    try {
      return { page: await fetchPage(size), first: size };
    } catch (error) {
      if (!(error instanceof ForgeError) || error.failure !== "too-fat") throw error;
      const thinner = Math.floor(size / 2);
      // At the floor the answer is not a smaller page, so report what the
      // provider said rather than grinding down to `first: 1`.
      if (thinner < MIN_PAGE) throw error;
      size = thinner;
    }
  }
}
