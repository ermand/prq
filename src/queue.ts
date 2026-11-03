/**
 * Work outstanding, and the loop that works through it.
 *
 * What this is *not* is the thing that stops prq bombarding a forge — that is
 * the pacer, and it lives inside the two HTTP paths so it cannot be bypassed by
 * anything, queued or not (`src/pace.ts`). This module answers a different
 * question: what happens to work nobody is watching (wayfinder ticket 0029).
 *
 * The decisions, because they are all narrower than the ticket assumed:
 *
 * - **A work item is one project's read**, not one page and not one request.
 *   Per-page items would need a durable GraphQL cursor, whose lifetime is not
 *   documented; per-request items would make the queue the only caller of
 *   `fetch`, which is invasive and, since ticket 0028 made a steady-state
 *   project cost *one* request, pointless. A project is the unit that already
 *   has a durable resume point: its watermark.
 * - **One request may answer several work items.** Incremental GitHub jobs are
 *   claimed up to fifty at a time and read by one grouped search, each against
 *   its own watermark. A job is still one project: it is claimed, finished and
 *   released on its own row, and whatever the group cannot answer soundly is
 *   read alone. Twenty movers went from twenty requests to one.
 * - **So no cursor is ever checkpointed.** An interrupted project restarts from
 *   its watermark, which is sound because the watermark only advances on a
 *   completed read, and cheap because a resumed read is the same one request.
 * - **At-least-once, and idempotent by construction.** A job may run twice — a
 *   claim can expire while its walk is still going — and that is safe because
 *   0028's write merges per pull request and replaces a pull request's review
 *   acts wholesale. Re-running a job costs a request, never a duplicate row.
 * - **The interactive sync does not go through the queue.** It is three points,
 *   a human is waiting, and queueing it would add latency for no budget saving.
 *   It is still *accounted* — every request it makes is in `forge_request` — and
 *   still *paced*, which is what the map actually wanted. There are therefore no
 *   priority classes and nothing can be starved.
 * - **A job that fails keeps failing on its own terms.** `denied` and `broken`
 *   are terminal: the job is dropped rather than retried, because neither
 *   improves and a GitLab retry is billed to a bucket shared with every other
 *   tool. `throttled` and `transient` are released with the interval the response
 *   stated, up to `MAX_JOB_ATTEMPTS`.
 */

import { PROVIDER_ORDER, performCensus, type CensusProgress } from "./engine";
import type { Provider } from "./domain";
import { CENSUS_GROUP } from "./query";
import { CLAIM_TIMEOUT_MS, type QueuedJob, type Store } from "./store";
import { ForgeError } from "./throttle";

/** The only kind of job there is. Named rather than implied, so a second one is additive. */
export const CENSUS_JOB = "census";

/**
 * How many times a job may be handed back before it is dropped.
 *
 * Three, matching the transport's own attempt ceiling — but these are *different*
 * attempts: the transport retries inside one request, this retries a whole
 * project read, minutes or hours later. A job that has failed three separate
 * times is not going to succeed on the fourth without something changing.
 */
export const MAX_JOB_ATTEMPTS = 3;

/**
 * How many jobs a drainer takes at once, when they can be answered together:
 * incremental GitHub reads, fifty of which one grouped search covers
 * (`CENSUS_GROUP`). Every other job is still taken alone. A whole read can run
 * for minutes, and fifty claims held through fifty of them would outlive
 * `CLAIM_TIMEOUT_MS` and be handed to a second drainer mid-walk.
 */
export const GROUP_CLAIM = CENSUS_GROUP;

/** Who holds a claim. Diagnostic only: correctness comes from the claim transaction. */
const holder = (): string => `${process.pid}@${Bun.env.HOSTNAME ?? "local"}`;

export interface DrainOutcome {
  /** Jobs finished, whether the read succeeded or failed terminally. */
  done: CensusProgress[];
  /** Jobs handed back for later, with the reason. */
  deferred: Array<{ repo: string; provider: Provider; failure: string; notBefore: string | null }>;
  /** True when the queue still holds work this drain could not take. */
  remaining: number;
}

/**
 * Adds a census job for every tracked project that has none.
 *
 * Enqueueing is idempotent by the queue's unique key, so this is safe to call
 * from anywhere and as often as anybody likes.
 */
export function enqueueCensus(
  store: Store,
  projects: Record<Provider, string[]>,
  at: Date,
  whole = false,
): number {
  let added = 0;
  for (const provider of PROVIDER_ORDER) {
    for (const repo of projects[provider] ?? []) {
      if (store.enqueue({ kind: CENSUS_JOB, provider, repo, whole }, at)) added += 1;
    }
  }
  return added;
}

/**
 * Works through the queue until it is empty, it is cancelled, or `limit` jobs
 * have been done.
 *
 * An empty queue costs exactly one query: there is no polling loop, nothing wakes
 * on a timer, and a drain with nothing to do exits immediately. That is the
 * answer to "what does the queue do when nothing is asked of it".
 */
export async function drain(
  store: Store,
  options: {
    onProgress?: (progress: CensusProgress) => void;
    signal?: AbortSignal;
    /** Stop after this many jobs. Unbounded by default. */
    limit?: number;
  } = {},
): Promise<DrainOutcome> {
  const { onProgress, signal, limit = Number.POSITIVE_INFINITY } = options;
  const outcome: DrainOutcome = { done: [], deferred: [], remaining: 0 };
  const by = holder();

  while (outcome.done.length < limit) {
    signal?.throwIfAborted();
    const first = store.claimJob(by, new Date());
    if (first === null) break;
    const jobs = [first];
    if (first.provider === "github" && !first.whole) {
      // Capped by `limit`, which counts jobs, not requests.
      while (jobs.length < GROUP_CLAIM && outcome.done.length + jobs.length < limit) {
        const next = store.claimJob(by, new Date(), { provider: "github", whole: false });
        if (next === null) break;
        jobs.push(next);
      }
    }

    try {
      // Straight through `performCensus`, which is the same path `prq census`
      // takes: the projects, their watermarks, the grouped read where the
      // provider offers one, the merging write, and the roster rebuilt once at
      // the end. A drainer that had its own copy of that sequence would be a
      // second implementation to keep honest.
      const only: Record<Provider, string[]> = { github: [], gitlab: [] };
      only[first.provider] = jobs.map((job) => job.repo);
      const progress = await performCensus(store, only, {
        onProgress,
        signal,
        rebuild: first.whole,
      });
      outcome.done.push(...progress);
      for (const job of jobs) store.finishJob(job.id);
    } catch (error) {
      if (signal?.aborted === true) {
        // Hand them straight back: a cancelled job is not a failed one, and the
        // next drain should find it due immediately.
        for (const job of jobs) store.releaseJob(job.id, null, MAX_JOB_ATTEMPTS);
        throw error;
      }
      for (const job of jobs) {
        const deferred = release(store, job, error);
        if (deferred !== null) outcome.deferred.push(deferred);
      }
    }
  }

  outcome.remaining = store.jobs().length;
  return outcome;
}

/**
 * Decides what a thrown failure does to its job.
 *
 * `performCensus` swallows a project's own failure into a progress row, so what
 * reaches here is the rarer kind: a token that could not be resolved, a store
 * write that failed, a bug. The classification is still worth honouring —
 * `denied` at 04:00 with an expired credential is the documented failure mode,
 * and retrying it every minute until the attempt ceiling would just spend a
 * shared bucket to learn the same thing three times.
 */
function release(
  store: Store,
  job: QueuedJob,
  error: unknown,
): DrainOutcome["deferred"][number] | null {
  const failure = error instanceof ForgeError ? error.failure : "broken";
  const waitMs = error instanceof ForgeError ? error.waitMs : null;
  if (failure === "denied" || failure === "broken") {
    // Terminal. The detail is already in `forge_request` and, for a census, in
    // `census_run.failed`; a dropped job is not a lost record.
    store.finishJob(job.id);
    return { repo: job.repo, provider: job.provider, failure, notBefore: null };
  }
  // A stated interval, or as soon as the next drain looks. Never sooner than the
  // claim timeout would have released it anyway.
  const notBefore = waitMs === null ? null : new Date(Date.now() + Math.min(waitMs, CLAIM_TIMEOUT_MS));
  const kept = store.releaseJob(job.id, notBefore, MAX_JOB_ATTEMPTS);
  return {
    repo: job.repo,
    provider: job.provider,
    failure: kept ? failure : `${failure} (gave up after ${MAX_JOB_ATTEMPTS} attempts)`,
    notBefore: notBefore === null ? null : notBefore.toISOString(),
  };
}
