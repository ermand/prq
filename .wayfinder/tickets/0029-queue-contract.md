---
id: 0029
title: What a work item is, and what the queue promises
parent: map-fetch
type: grilling
status: closed
assignee: Main
blocked_by: [0023, 0025, 0026]
---

## Question

The seam the whole map rests on. Blocked on knowing both forges' real limits and
on knowing what two writers do to this store, because granularity that ignores
either is a guess.

Resolve:

- **What one work item is.** One project's census, one page of one walk, or one
  HTTP request. The trade is concrete: per-project items are cheap to store and
  cannot resume mid-walk; per-page items resume exactly but require the cursor
  to be durable and the walk to be restartable from it; per-request items make
  the queue the only thing that ever calls `fetch` and are the most invasive.
- **Whether a cursor is durable state.** A GraphQL cursor is opaque and its
  lifetime is not documented as unbounded. If a checkpointed cursor can go
  stale, resume has to fall back to re-walking from the watermark, which changes
  what a checkpoint is worth.
- **What the queue promises.** At-least-once or at-most-once; whether an item is
  idempotent (a re-walked page must be safe to apply twice, which ties directly
  to [How a census becomes incremental](./0028-incremental-census.md));
  and what happens to an item that fails permanently rather than transiently.
- **Whether the interactive sync goes through the queue.** It is 2 requests at
  cost 1 each and a human is watching it, so queueing it adds latency for no
  budget saving. But a sync that bypasses the queue is traffic the queue cannot
  account for, and the point of the map is that nothing bombards a forge. Decide,
  and if there are priority classes, decide what preempts what and whether a
  paced census can be starved by interactive work.
- **Where the budget lives.** One shared allowance per provider, tracked in the
  store so it survives the process, versus in-memory per drainer. If pacing must
  be conservative by construction — the likely finding if the CPU-time rule is
  unobservable — then the pacing constant is a policy value and needs a home.
- **What the seam looks like in code.** `ProviderClient` and `CensusClient` take
  a `token` and a `signal` and own their own `fetch`. Either they gain a way to
  ask permission before each request, or the queue wraps them from outside and
  they lose the ability to page. Name which, because it decides whether
  `src/github.ts` and `src/gitlab.ts` change shape or merely gain a dependency.
- **What the queue does when it is empty and nothing is asked of it.** A queue
  with no work must cost nothing — no polling loop that wakes every second for
  no reason.

## What the research settled before this ticket starts (2026-08-26)

All three blockers are closed. Four of their findings constrain this ticket's
answer rather than merely informing it:

- **Pacing cannot be reactive.** The binding limit is the secondary CPU-time
  rule — 90s of CPU per 60s of real time, 60s of it for GraphQL — and GitHub
  states there is no way to check secondary-limit status. `performCensus` runs
  at ~99% of that allowance continuously. So "where the budget lives" is not a
  question about reading `x-ratelimit-remaining`; it is a question about an
  **enforced duty cycle**, and the pacing constant is a policy value with no
  feedback signal behind it on GitHub.
- **GitLab is the opposite and needs its own policy.** It has no points budget
  at all — requests per minute in one bucket, plus a second ceiling **per IP**
  shared with every other tool on the machine — but it *does* report
  `queryComplexity { limit score }` pre-execution, so its page size can be
  computed rather than fixed. One queue, two pacing policies, and the map's
  "provider-agnostic queue" premise has to survive that asymmetry.
- **Claiming an item needs `BEGIN IMMEDIATE`.** `db.transaction()` emits
  DEFERRED `BEGIN`, and a read-then-write transaction fails with
  `SQLITE_BUSY_SNAPSHOT` (errno 517) which **no `busy_timeout` value retries** —
  measured failing in 0.2ms at `busy_timeout` 5000. Also: `busy_timeout` is
  per-connection and `bun:sqlite` defaults it to 0, so a drainer that does not
  open through `Store.open` has no retry at all; and because `bun:sqlite` is
  synchronous, a 5s `busy_timeout` is a 5s freeze of the drainer's JS thread
  rather than a background wait. That is a real argument about where the queue's
  waiting happens.
- **Contention is not the constraint it looked like.** The whole 20-project
  census holds the write lock for 92.2ms in total, worst single transaction
  9.53ms, and 2700 concurrent reads across a deliberately stalled replace never
  saw a torn state. So item granularity should be chosen for resumability and
  idempotency, not to shorten transactions.
- **A cheaper unit of work exists than "one page of one repository".** 0024
  measured one `search(… updated:>=<date>)` returning every pull request that
  moved across 18 repositories, with reviews, at cost 1 — capped at 1000
  results. That is a candidate work item spanning *many* projects, which the
  granularity options in the question above do not contemplate.

## Resolved and built (2026-08-26)

**The headline, and it inverts the map's premise: the thing that stops prq
bombarding a forge is not the queue — it is the pacer, and it lives inside the
two HTTP paths.** `src/pace.ts` sits in front of every `fetch`, so a queued
census, an interactive sync and anything a future feature adds are all held to the
same ceiling whether or not they went through a queue. The queue answers a
different and narrower question: what happens to work nobody is watching.

That split is what let every other answer below get smaller.

### The answers

- **A work item is one project's read.** Not a page, not a request. Ticket 0028
  changed the arithmetic underneath this question: a steady-state project is now
  **one request**, so per-request items would be the most invasive option for no
  gain, and per-page items would need durable cursors for a walk that no longer
  happens.
- **A cursor is never durable state — the question dissolves.** An interrupted
  project restarts from its watermark, which is already durable, already sound
  (it only advances on a completed read) and already cheap. Nothing is
  checkpointed mid-walk, so a GraphQL cursor's undocumented lifetime never
  matters.
- **At-least-once, idempotent by construction.** A claim can expire while its
  walk is still running, so a job *can* run twice; that is safe because 0028's
  write merges per pull request and replaces a pull request's review acts
  wholesale. Measured on real data: 170 of 336 pull requests re-read, totals
  unchanged at 336 and 1140.
- **A permanent failure is dropped, not retried.** `denied` and `broken` are
  terminal — neither improves, and a GitLab retry is billed to a bucket shared
  with every other tool on the machine. `throttled` and `transient` are released
  with the interval the response stated, up to three attempts.
- **The interactive sync does not go through the queue**, and does not need to.
  It is four points with a human waiting; queueing it would add latency for no
  budget saving. It is *accounted* — every request is in `forge_request` — and
  *paced*, which is what "nothing bombards a forge" actually required. So there
  are **no priority classes and nothing can starve**, which is the whole of the
  preemption question the ticket asked.
- **The budget lives in the request log.** No new counter, no new table, nothing
  to drift: the pacer reads `forge_request` — the log 0027 built — sums the last
  minute of one provider's response time, and waits if that exceeds
  `DUTY_BUDGET_MS`. The policy value has a home and one line of justification:
  **half** of GitHub's documented 60s-of-GraphQL-per-60s, because the rule cannot
  be observed and the allowance is shared with every other tool holding the token.
  The wait is *computed* — the instant the window will have rolled far enough —
  not polled.
- **The seam in code: neither of the two the ticket offered.** `ProviderClient`
  and `CensusClient` did not gain a permission call and were not wrapped from
  outside. They kept their own `fetch` and their own paging, and the pacer went
  *inside* the two functions that already were the single HTTP path per provider.
  So `src/github.ts` and `src/gitlab.ts` gained a dependency and kept their shape.
- **An empty queue costs one query.** `drain` claims, finds nothing, and returns.
  No polling loop, nothing on a timer.

### The cheaper unit of work, considered and refused

0024's `search(… updated:>=)` across many projects at cost 1 is real and it is
what makes an incremental census cheap — but as a *work item* spanning eighteen
projects it re-introduces a shared failure domain: one project's problem fails the
other seventeen, and a partial result cannot advance seventeen watermarks
honestly. Per-project the same search costs one request anyway. Refused on those
grounds, not on effort.

### Verified live

- Cold queued census of three projects, then the same command again: **17.3s then
  1.28s**, queue empty after each.
- Two claimants racing one job: the second gets nothing. A claim aged past
  `CLAIM_TIMEOUT_MS` is reclaimable, and the attempt count carries so a job that
  keeps dying still runs out.
- **The pacer waited 11.2 seconds** before the tenth request of a `--full` run
  that followed another one, then carried on — visible in `forge_request`'s own
  timestamps.

### A bug the classification found in production, worth recording

A repository that does not exist answers HTTP 200 with `data: { repository: null }`
and a `NOT_FOUND` error. 0030's first cut read "partial data beside errors" as
GitLab's timeout shape and classified it `too-fat`, so the walk halved its page
three times over a project that was never there. The rule is GitLab's and only
GitLab's; it is now gated on the provider, and a non-existent project costs
exactly one request.
