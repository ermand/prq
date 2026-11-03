/**
 * Orchestration shared by every front-end: read the store, or sync and diff.
 *
 * Deliberately free of any renderer import. This lived in `cli.ts` until a second
 * front-end arrived, at which point importing `readAll` also dragged
 * `@opentui/core` — a terminal renderer — into a web server bundle.
 *
 * Providers sync **independently**: each commits its own baseline, so one being
 * unreachable freezes only its own diff.
 */

import type { CensusClient, RepoCensus } from "./census";
import { diff, type Change } from "./changes";
import { sanitize, type Provider, type PullRequest } from "./domain";
import { github, githubCensus, githubToken, indexRepoCensus, probeMoved } from "./github";
import { gitlab, gitlabCensus } from "./gitlab";
import type { ProviderClient } from "./providers";
import type { Store, SyncRecord } from "./store";

const CLIENTS: Record<Provider, ProviderClient> = { github, gitlab };
export const PROVIDER_ORDER: Provider[] = ["github", "gitlab"];

export interface ProviderOutcome {
  provider: Provider;
  /** Null when the scan was partial, so nothing was committed. */
  sync: SyncRecord | null;
  prs: PullRequest[];
  changes: Change[];
  failures: string[];
  baselineReset: boolean;
  /** Wall-clock time the shown rows describe. */
  at: Date | null;
  viewer: string;
}

export interface SyncOutcome {
  byProvider: ProviderOutcome[];
  prs: PullRequest[];
  changes: Change[];
  failures: string[];
}

/**
 * Fetches one provider, diffs against its stored state, and commits — but only
 * when its scan was whole. A partial result committed as a baseline makes every
 * later diff inherit the hole, so a partial scan is shown and discarded.
 */
export async function syncProvider(
  store: Store,
  provider: Provider,
  projects: string[],
  signal?: AbortSignal,
): Promise<ProviderOutcome> {
  const previous = store.read(provider);
  const empty: ProviderOutcome = {
    provider,
    sync: previous.sync,
    prs: previous.prs,
    changes: previous.changes,
    failures: [],
    baselineReset: previous.sync?.baselineReset ?? false,
    at: previous.sync === null ? null : new Date(previous.sync.at),
    viewer: previous.sync?.viewer ?? "",
  };
  // A provider with no configured projects is not scanned and not failed. Its
  // previously stored rows, if any, are left exactly as they were.
  if (projects.length === 0) return empty;

  const client = CLIENTS[provider];
  const result = await client.scan(projects, await client.token(), signal);

  // No comparable baseline. `prs.length !== sync.prCount` catches both a schema
  // drop and rows rejected on read — diffing against a short baseline would
  // fabricate a `left` for every missing row and a `joined` the sync after. A
  // previous sync that legitimately stored zero rows is NOT a reset.
  const baselineReset =
    previous.sync === null ||
    previous.incomplete ||
    previous.prs.length !== previous.sync.prCount;

  if (result.failed.length > 0) {
    // Not committed, and the previous rows stay on screen: a scan that could not
    // see the whole set cannot say what left it, and showing only the half it did
    // see would read as "everything else was merged". `changes` is cleared rather
    // than carried, because the stored changes describe the previous row set and
    // could otherwise reference a PR absent from the list.
    return {
      ...empty,
      changes: [],
      failures: result.failed.map(sanitize),
    };
  }

  const changes = baselineReset ? [] : diff(previous.prs, result.rows);
  const sync = store.commit({
    provider,
    viewer: result.viewer,
    repos: projects,
    prs: result.rows,
    changes,
    baselineReset,
  });
  return {
    provider,
    sync,
    prs: result.rows,
    changes,
    failures: [],
    baselineReset,
    at: new Date(sync.at),
    viewer: result.viewer,
  };
}

/** Syncs every configured provider, independently and in parallel. */
export async function performSync(
  store: Store,
  projects: Record<Provider, string[]>,
  signal?: AbortSignal,
): Promise<SyncOutcome> {
  const settled = await Promise.allSettled(
    PROVIDER_ORDER.map((provider) =>
      syncProvider(store, provider, projects[provider], signal),
    ),
  );

  const byProvider = settled.map((outcome, index) => {
    const provider = PROVIDER_ORDER[index]!;
    if (outcome.status === "fulfilled") return outcome.value;
    // A throw is this provider's failure alone. Its stored rows stay on screen —
    // dropping them would read as "everything there was merged".
    const previous = store.read(provider);
    return {
      provider,
      sync: previous.sync,
      prs: previous.prs,
      changes: previous.changes,
      // Server-supplied text reaching a renderer. Sanitised here rather than in
      // each provider, so the boundary is one place: this also covers subprocess
      // stderr embedded in a token error, which `glab` styles with ANSI.
      failures: [sanitize(`${provider}: ${outcome.reason?.message ?? outcome.reason}`)],
      baselineReset: previous.sync?.baselineReset ?? false,
      at: previous.sync === null ? null : new Date(previous.sync.at),
      viewer: previous.sync?.viewer ?? "",
    } satisfies ProviderOutcome;
  });

  return collate(byProvider);
}

/** Reads every provider's stored state without touching the network. */
export function readAll(store: Store): SyncOutcome {
  return collate(
    PROVIDER_ORDER.map((provider) => {
      const state = store.read(provider);
      return {
        provider,
        sync: state.sync,
        prs: state.prs,
        changes: state.changes,
        failures: state.incomplete
          ? [`${provider}: stored state was unreadable in part`]
          : [],
        baselineReset: state.sync?.baselineReset ?? false,
        at: state.sync === null ? null : new Date(state.sync.at),
        viewer: state.sync?.viewer ?? "",
      } satisfies ProviderOutcome;
    }),
  );
}

function collate(byProvider: ProviderOutcome[]): SyncOutcome {
  return {
    byProvider,
    prs: byProvider.flatMap((p) => p.prs),
    changes: byProvider.flatMap((p) => p.changes),
    failures: byProvider.flatMap((p) => p.failures),
  };
}

/**
 * The age shown for a mixed board: the **oldest** baseline, never the newest.
 * A fresh half must not hide a stale one.
 */
export function oldestSync(byProvider: ProviderOutcome[]): Date | null {
  const times = byProvider
    .filter((p) => p.prs.length > 0 || p.sync !== null)
    .map((p) => p.at)
    .filter((at): at is Date => at !== null);
  if (times.length === 0) return null;
  return times.reduce((a, b) => (a.getTime() <= b.getTime() ? a : b));
}

/** Every viewer that contributed rows, for the header. */
export function viewersOf(byProvider: ProviderOutcome[]): string {
  return [...new Set(byProvider.filter((p) => p.viewer !== "").map((p) => p.viewer))].join(
    " · ",
  );
}

/**
 * Census orchestration.
 *
 * Separate from `syncProvider` on purpose. A sync is fast, ego-scoped and
 * destructive; a census is slow, repo-wide and accumulative, and the two must
 * never share a code path or a table.
 */

export interface CensusProgress {
  provider: Provider;
  repo: string;
  /** 1-based, over every project in the run. */
  index: number;
  total: number;
  /**
   * What this read returned — the whole project on a `full` read, and only the
   * pull requests that moved on an `incremental` one. The stored total is
   * `censusRuns()`, not this.
   */
  prs: number;
  reviews: number;
  /** How much of the project this read covered. */
  scope: "full" | "incremental";
  failed: string | null;
  truncated: boolean;
}

const CENSUS_CLIENTS: Record<Provider, CensusClient> = {
  github: githubCensus,
  gitlab: gitlabCensus,
};

/**
 * Indexes every project and drops the stored pull requests they no longer list.
 *
 * A sweep of its own rather than a step inside a read, and the separation is the
 * whole trick: this answers *"what still exists"* while the probe below answers
 * *"what moved"*. They are different questions with different answers, so running
 * them separately means a reconciliation still checks all 34 projects while only
 * the ones that actually moved get read.
 *
 * Cheap because it asks for nothing it does not need. An index page carries
 * numbers and instants — 0.66s measured — against 4.43s for the same page
 * carrying titles, diff stats and fifty reviews each. Re-downloading the payload
 * of a pull request that was merged eight months ago tells you nothing you did
 * not already store.
 *
 * GitHub only, and not for want of trying: this is the pass that *removes*
 * history, so it needs a complete list of numbers, and GitLab's equivalent index
 * has not been verified. A GitLab project is read whole whenever it has no
 * watermark, which reconciles it by replacement.
 *
 * Failures are swallowed per project on purpose. Reconciliation is tidiness — it
 * drops rows for pull requests that no longer exist — so a project whose index
 * walk fails must not lose the read that follows it.
 */
export async function reconcileAll(
  store: Store,
  projects: Record<Provider, string[]>,
  signal?: AbortSignal,
  onPruned?: (repo: string, pruned: number) => void,
): Promise<{ indexed: number; pruned: number }> {
  const stored = new Set(
    store.censusPrs({ provider: "github" }).map((pr) => pr.repo),
  );
  let indexed = 0;
  let pruned = 0;
  for (const repo of projects.github ?? []) {
    signal?.throwIfAborted();
    // Nothing stored means nothing to reconcile, and the read that follows will
    // walk the project whole anyway.
    if (!stored.has(repo)) continue;
    try {
      const index = await indexRepoCensus(repo, await githubToken(), signal);
      // A truncated index is refused rather than trusted: a partial list of
      // numbers would make every pull request it did not reach look deleted.
      if (index === null) continue;
      indexed += 1;
      const gone = store.pruneCensus("github", repo, index.numbers);
      pruned += gone;
      if (gone > 0) onPruned?.(repo, gone);
    } catch (error) {
      if (signal?.aborted === true) throw error;
      // Reported by the read that follows, which will hit the same wall.
    }
  }
  return { indexed, pruned };
}

/** What one probe decided, for the caller that has to report it. */
export interface Narrowed {
  /** The projects worth reading, in the shape `performCensus` takes. */
  projects: Record<Provider, string[]>;
  /** Projects the probe ruled out — requests that will not happen. */
  skipped: string[];
  /** False when no probe was possible, so nothing was ruled out. */
  probed: boolean;
}

/**
 * Asks one question of the whole fleet — "how recently did each of you move?" —
 * and returns only the projects worth reading.
 *
 * **Cost 1 and a few seconds for up to a hundred repositories**, measured,
 * against one request per project without it. On the driver's fleet at a
 * two-hour floor 4 of 32 had moved, so 28 projects' worth of requests never
 * happened. This is the answer to the obvious objection to an incremental
 * census: it still had to ask every project whether anything had changed, and
 * most of them had nothing to say because their pull requests were merged and
 * finished months ago.
 *
 * Two rules keep it honest:
 *
 * - **A project with no watermark is always read.** Nothing is trusted about it,
 *   so there is nothing to rule out.
 * - **Each project is compared against its own watermark**, which is why the
 *   probe reports the newest instant per project rather than a bare set of names
 *   — and why one project left stale for a month no longer drags the whole
 *   fleet's question back with it.
 *
 * GitLab is passed through untouched: it has no equivalent one-request probe that
 * has been verified, and its census walks whole regardless.
 */
export async function narrowToMoved(
  store: Store,
  projects: Record<Provider, string[]>,
  signal?: AbortSignal,
): Promise<Narrowed> {
  const watermarks: Record<string, string | null> = {};
  for (const run of store.censusRuns()) {
    watermarks[`${run.provider}:${run.repo}`] = run.watermark;
  }

  const github = projects.github ?? [];
  const trusted = github.filter((repo) => watermarks[`github:${repo}`] != null);
  const untrusted = github.filter((repo) => watermarks[`github:${repo}`] == null);
  // One project to rule out is not worth a request of its own to rule it out
  // with: the probe would cost exactly what reading it costs.
  if (trusted.length < 2) {
    return { projects: { github, gitlab: projects.gitlab ?? [] }, skipped: [], probed: false };
  }

  const latest = await probeMoved(trusted, await githubToken(), signal);
  const worth = trusted.filter((repo) => {
    const at = latest[repo];
    return at !== undefined && at > watermarks[`github:${repo}`]!;
  });
  return {
    projects: { github: [...untrusted, ...worth], gitlab: projects.gitlab ?? [] },
    skipped: trusted.filter((repo) => !worth.includes(repo)),
    probed: true,
  };
}

export interface CensusOptions {
  onProgress?: (progress: CensusProgress) => void;
  signal?: AbortSignal;
  /**
   * Ignore every watermark and re-read each project whole, payloads and all.
   *
   * The escape hatch, not the routine pass: it re-downloads pull requests that
   * were merged months ago and cannot have changed. Reach for it when the stored
   * history is *wrong*, not when it might be incomplete — `reconcileAll` answers
   * that far more cheaply.
   */
  rebuild?: boolean;
}

/**
 * Censuses every configured project, committing each as it lands.
 *
 * Sequential by design. GitHub's secondary rate limits punish concurrency far
 * harder than the primary budget this costs, and a project committed the moment
 * it is read means an interrupted census keeps everything it already earned.
 *
 * Incremental by default, from the watermark each project's last good read left
 * behind. A project with no watermark — never censused, or last censused by a
 * build before v7 — is read whole, and so is every project under `rebuild`. The
 * provider decides whether it can honour the watermark at all and says so in
 * `scope`; the store then merges or replaces accordingly.
 *
 * Projects that have a watermark are first offered to the provider as a group
 * (`readGrouped`), which on GitHub turns twenty one-page searches into one
 * search. Whatever the group could not answer soundly is read on its own below,
 * exactly as before.
 *
 * Reconciliation is not here: `reconcileAll` above is a sweep of its own, run
 * before a census rather than inside it, because "what still exists" and "what
 * moved" are different questions and answering them separately is what lets a
 * reconciliation check every project while reading only the ones that moved.
 */
export async function performCensus(
  store: Store,
  projects: Record<Provider, string[]>,
  options: CensusOptions = {},
): Promise<CensusProgress[]> {
  const { onProgress, signal, rebuild = false } = options;
  const queue = PROVIDER_ORDER.flatMap((provider) =>
    (projects[provider] ?? []).map((repo) => ({ provider, repo })),
  );
  // Read once, before the first request: a run's floors must not shift under it
  // as its own writes land.
  const watermarks: Record<string, string | null> = {};
  for (const run of store.censusRuns()) {
    watermarks[`${run.provider}:${run.repo}`] = run.watermark;
  }
  const done: CensusProgress[] = [];
  const grouped = rebuild ? new Map<string, RepoCensus>() : await readGrouped(queue, watermarks, signal);

  try {
    for (const [i, { provider, repo }] of queue.entries()) {
      signal?.throwIfAborted();
      const since = rebuild ? null : (watermarks[`${provider}:${repo}`] ?? null);
      let progress: CensusProgress;
      try {
        const census =
          grouped.get(`${provider}:${repo}`) ??
          (await CENSUS_CLIENTS[provider].censusRepo(repo, since, signal));
        store.writeCensus(census, new Date());
        progress = {
          provider,
          repo,
          index: i + 1,
          total: queue.length,
          prs: census.prs.length,
          reviews: census.reviews.length,
          scope: census.scope,
          failed: census.failed,
          truncated: census.truncated,
        };
      } catch (error: unknown) {
        // One unreachable project must not abandon the rest of the run — the
        // driver's GitLab token has expired mid-operation before.
        if (signal?.aborted) throw error;
        progress = {
          provider,
          repo,
          index: i + 1,
          total: queue.length,
          prs: 0,
          reviews: 0,
          scope: "full",
          failed: sanitize(error instanceof Error ? error.message : String(error)),
          truncated: false,
        };
        store.writeCensus(
          {
            provider,
            repo,
            prs: [],
            reviews: [],
            scope: "full",
            through: null,
            reviewPrecision: "exact",
            failed: progress.failed,
            truncated: false,
          },
          new Date(),
        );
      }
      done.push(progress);
      onProgress?.(progress);
    }
  } finally {
    // Once per run rather than once per project: the rebuild is a full-corpus
    // rescan, and it was ~60ms of the census's 92ms of write-lock time when
    // twenty projects each paid it. In a `finally` because it is derived from
    // whatever landed — a cancelled run must not leave the roster describing a
    // corpus that has already changed underneath it.
    if (done.some((p) => p.failed === null)) store.recomputeContributors();
  }

  return done;
}

/**
 * Every project that has a watermark, offered to its provider as one group.
 *
 * Keyed `provider:repo`; a project absent from the map is read on its own. A
 * throw from the group is not recorded against anyone: each member's own read
 * follows, meets the same wall, and reports it in its own words.
 */
async function readGrouped(
  queue: Array<{ provider: Provider; repo: string }>,
  watermarks: Record<string, string | null>,
  signal?: AbortSignal,
): Promise<Map<string, RepoCensus>> {
  const out = new Map<string, RepoCensus>();
  for (const provider of PROVIDER_ORDER) {
    const client = CENSUS_CLIENTS[provider];
    if (client.censusGroup === undefined) continue;
    const members = queue.flatMap(({ provider: p, repo }) => {
      const since = p === provider ? watermarks[`${provider}:${repo}`] : null;
      return since == null ? [] : [{ repo, since }];
    });
    if (members.length < 2) continue;
    let read: Array<RepoCensus | null>;
    try {
      read = await client.censusGroup(members, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      continue;
    }
    read.forEach((census, i) => {
      if (census !== null) out.set(`${provider}:${members[i]!.repo}`, census);
    });
  }
  return out;
}
