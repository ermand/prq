/**
 * What every forge request said, on its way past.
 *
 * The driver was throttled on a census and prq kept nothing: `post()` read the
 * status and discarded every header, so a 403 became the string
 * `GitHub returned 403` and the census row that recorded it was overwritten by
 * the next successful run. Wayfinder ticket 0027 exists because that throttle is
 * unreproducible from the data prq kept.
 *
 * This module is the observation seam, and nothing else: it classifies nothing,
 * retries nothing and paces nothing — those are tickets 0030 and 0031. The two
 * HTTP paths (`src/github.ts`, `src/gitlab.ts`) hand every response to
 * `recordTraffic`, successes included, and whoever owns a store installs a sink
 * with `observeTraffic`. With no sink installed the whole thing is one null
 * check, which is what keeps it out of the tests' way.
 *
 * Two rules the research (tickets 0023 and 0025) paid for:
 *
 * - **An absent header is null, never zero.** A GitHub 502 carries no
 *   `x-ratelimit-*` at all and a 403 rate limit carries the full set but
 *   degenerate (`limit 0, used 0, remaining 0`). Storing a missing header as `0`
 *   would fabricate an exhausted budget, which is exactly the reading that would
 *   send a future pacer to sleep for an hour for no reason.
 * - **Headers are allowlisted, never copied wholesale.** These rows are a
 *   diagnostic log that outlives the process; `set-cookie` and friends have no
 *   business in it.
 */

import { sanitize, type Provider } from "./domain";

/**
 * Header names worth keeping, by exact match. `x-github-request-id` is the only
 * signal present on all seven failure shapes 0023 measured live, and the only
 * route to reporting a throttle to GitHub. `x-runtime` is GitLab's
 * discriminator — 34ms for a complexity rejection against ~30s for a
 * server-side timeout — and it is free.
 */
const KEEP: Record<string, true> = {
  "content-type": true,
  date: true,
  "retry-after": true,
  "x-github-request-id": true,
  "x-poll-interval": true,
  "x-request-id": true,
  "x-runtime": true,
};

/**
 * Header families worth keeping. GitHub spells them `x-ratelimit-*`; GitLab
 * returns five lowercase `ratelimit-*` headers on every response measured,
 * including 304 and 401, and `ratelimit-name` is the one that reveals *which*
 * bucket was charged.
 */
const KEEP_PREFIXES = ["ratelimit-", "x-ratelimit-"];

/** A header value is remote text. Bounded and sanitised like any other. */
const VALUE_LIMIT = 200;

/** Enough of a body to identify the failure. A 429's whole body is 12 bytes. */
const BODY_LIMIT = 500;

/** The signals a response carried, with absence preserved. */
export interface ForgeSignals {
  /** Requests or points left in the bucket that was charged; null if unstated. */
  remaining: number | null;
  /** Which bucket was charged. GitLab says; GitHub does not. */
  bucket: string | null;
  requestId: string | null;
  /** Kept as text: GitLab sends seconds, and HTTP allows a date. */
  retryAfter: string | null;
  /** Server-side processing time, GitLab's timeout-versus-rejection tell. */
  runtime: string | null;
  contentType: string | null;
  /** Every allowlisted header, for the shapes nobody has met yet. */
  headers: Record<string, string>;
}

/** One request to a forge, as the log remembers it. */
export interface ForgeRequest {
  provider: Provider;
  /** The query's shape — `scan`, `census` — never the query text. */
  query: string;
  at: string;
  ms: number;
  /** 1-based. Above 1 means something was retried, which is worth knowing. */
  attempt: number;
  /** Null when there was no HTTP response at all: DNS, reset, abort. */
  status: number | null;
  /**
   * Points this request declared before it was sent, or null for a provider
   * with no point model. GitHub bills a timed-out query its full declared cost
   * plus ten on a response that carries no rate-limit headers, so the declared
   * value is the only way that spend is ever visible.
   */
  cost: number | null;
  /**
   * Which kind of failure this was, or null on success. Classified by
   * `src/throttle.ts`; stored as the plain string so the log stays readable by
   * anything holding the file, including sqlite3.
   */
  failure: string | null;
  /** The failure, sanitised and token-free. Null on success. */
  detail: string | null;
  /** First bytes of a failing body. Null on success — that body is the payload. */
  body: string | null;
  signals: ForgeSignals;
}

export interface TrafficSink {
  recordRequest(request: ForgeRequest): void;
  /**
   * What has been spent on this provider in the last `windowMs`, as epoch-ms
   * timestamps and durations — the pacer's only input (`src/pace.ts`).
   *
   * Optional, and a sink that cannot answer simply is not paced: pacing is a
   * property of a stored history, and a caller with no store has none.
   */
  recentSpend?(provider: Provider, windowMs: number): Array<{ at: number; ms: number }>;
}

let sink: TrafficSink | null = null;

/** Installs the sink, or removes it with null. Returns the one it replaced. */
export function observeTraffic(next: TrafficSink | null): TrafficSink | null {
  const previous = sink;
  sink = next;
  return previous;
}

/**
 * The installed sink.
 *
 * Exists so a caller standing down can check it is still the one installed: the
 * web server opens and closes a store per request, and clearing a sink another
 * request installed would silence that request's log.
 */
export function currentTraffic(): TrafficSink | null {
  return sink;
}

/**
 * Hands one request to the installed sink, if there is one.
 *
 * Swallows the sink's failure deliberately: a scan must not fail because its
 * diagnostic log could not be written. The log is evidence about the fetch, not
 * part of it.
 */
export function recordTraffic(request: ForgeRequest): void {
  if (sink === null) return;
  try {
    sink.recordRequest(request);
  } catch {
    // Diagnostics are never worth a failed request.
  }
}

/**
 * The shortest string treated as a secret.
 *
 * Every real credential is far longer — `glpat-` personal tokens are 26
 * characters, `ghp_` 40, OAuth bearers longer still — and without a floor a
 * one-character token turns "GitLab returned 429" into "Gi***Lab re***urned
 * 429". Measured that way, on a test whose token was `t`.
 */
const SECRET_MIN = 8;

/**
 * Removes this process's token from remote text.
 *
 * Belt and braces — a forge has no reason to echo the credential back — but
 * these rows are written to a file that outlives the process, and replacing the
 * exact secret is the only guard that does not depend on guessing its shape:
 * `glpat-`, `gloas-` and OAuth bearers all differ.
 */
export function redact(text: string, token: string): string {
  return token.length < SECRET_MIN ? text : text.split(token).join("***");
}

/** The allowlisted signals of one response. */
export function captureSignals(headers: Headers): ForgeSignals {
  const kept: Record<string, string> = {};
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    if (KEEP[key] === true || KEEP_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      kept[key] = sanitize(value).slice(0, VALUE_LIMIT);
    }
  }
  const get = (name: string): string | null => kept[name] ?? null;
  // GitHub's spelling first, then GitLab's; no response carries both. A header
  // that is absent, blank or not an integer stays null — a budget nobody stated
  // must never read as a budget of zero.
  const stated = (get("x-ratelimit-remaining") ?? get("ratelimit-remaining"))?.trim() ?? "";
  // Not `Number(stated)`: `Number("")` is 0, which is the one wrong answer here.
  const remaining = stated === "" ? Number.NaN : Number(stated);
  return {
    remaining: Number.isInteger(remaining) ? remaining : null,
    bucket: get("ratelimit-name"),
    requestId: get("x-github-request-id") ?? get("x-request-id"),
    retryAfter: get("retry-after"),
    runtime: get("x-runtime"),
    contentType: get("content-type"),
    headers: kept,
  };
}

/**
 * The signals of a response that never arrived. Frozen and shared: every field
 * is absent, and absent is not zero.
 */
export const NO_SIGNALS: ForgeSignals = Object.freeze({
  remaining: null,
  bucket: null,
  requestId: null,
  retryAfter: null,
  runtime: null,
  contentType: null,
  headers: Object.freeze({}) as Record<string, string>,
});

/** The first bytes of a failing body, sanitised and token-free. */
export function captureBody(body: string, token: string): string {
  return sanitize(redact(body, token)).slice(0, BODY_LIMIT);
}
