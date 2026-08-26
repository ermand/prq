---
id: 0029
title: What a work item is, and what the queue promises
parent: map-fetch
type: grilling
status: open
assignee: ~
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
