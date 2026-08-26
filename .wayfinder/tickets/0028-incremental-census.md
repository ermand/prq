---
id: 0028
title: How a census becomes incremental without losing what disappeared
parent: map-fetch
type: grilling
status: closed
assignee: Main
blocked_by: []
---

## Question

The biggest lever on the map, and independent of the queue: **the census
re-walks all 2181 pull requests and 3565 review acts on every run**, ~55 pages
and ~2m21s. It does that because `writeCensus` (`src/store.ts:899-925`) is a
**full replace** scoped to `(provider, repo)`, and the other map already ruled
that `since` must not be exposed on top of a full replace — a bounded walk would
delete the history and write back only the recent slice, destroying exactly what
the flag appears to preserve.

`readRepoCensus` already implements the watermark half correctly: pages arrive
newest-updated first, and the first row predating the floor ends the walk
(`src/github.ts:429-436`). What is missing is a write that merges.

Resolve:

- **What replaces the full replace.** An upsert keyed on
  `(provider, repo, number)` is the obvious move, but the full replace exists for
  a stated reason: a pull request the walk no longer sees — squashed history, a
  transferred repository, a deleted fork — would otherwise sit in the dashboard
  forever. A merging write reintroduces exactly that. Decide whether the answer
  is a periodic full reconciliation, a tombstone, a generation counter, or
  accepting the stale row and saying so.
- **What a review's identity is.** `census_review` is deliberately unkeyed,
  because "the same reviewer can act repeatedly on one pull request, and the
  sequence is the interesting part" (`src/census.ts:61-64`). An incremental write
  that re-reads a pull request must not double its review acts. Reviews are
  currently deleted per repo and reinserted; merging needs either a key or a
  per-pull-request replace.
- **What the watermark is, and where it lives.** `census_run.at` currently means
  "when we last walked", and a *failed* attempt overwrites it
  (`src/store.ts:918` returns after the run row is already written). A watermark
  means "how far forward this history is trusted" — a different value, which a
  failure must not advance.
- **Whether `updatedAt` is a sound floor at all.** It moves on a comment, a
  label, a push. Does it move when a *review* is submitted? If not, a review on
  an otherwise untouched pull request is invisible to the walk and the
  incremental census silently under-counts the thing the profile pages are built
  on. This is the question most likely to falsify the whole approach — settle it
  with evidence, not with reasoning.
- **What the first census of a new project still costs.** Incremental does
  nothing for a cold project or a newly added one, which still walks whole. So
  the queue is not made redundant by this ticket, and the interaction should be
  named rather than assumed.
- **Whether a full re-census stays available**, how it is asked for, and what it
  means for the watermark.

## What the research handed this ticket (2026-08-26)

[Whether a request can be free](./0024-conditional-requests.md) set out to
answer the caching question, refused both of its own options, and produced the
mechanism this ticket needs instead. Do not re-derive any of it:

- **The floor question is answered: reviews do bump `updated_at`.** Measured on
  1238 of 1241 pull requests carrying reviews across 20 repositories. So the
  walk's watermark is sound in principle — the risk this ticket flagged as most
  likely to falsify the approach does not falsify it.
- **But a watermark at exactly `max(updated_at)` is wrong.** Bursts of
  `COMMENTED` reviews coalesce into a single bump, leaving trailing members up
  to **6 seconds** past `updated_at` — durably, not transiently:
  `nebulaltd/pok-auctions#240` still shows three reviews at `:48/:49/:51` against
  an `updated_at` of `09:21:48`, fifteen days later. The watermark must carry a
  margin. 6s is the measured floor; 5 minutes also absorbs edge-cache and
  search-index lag.
- **There is a far cheaper walk than paging the repository.** One
  `search(type: ISSUE, "<repo: qualifiers> is:pr updated:>=<date>")` returned
  **all 81 pull requests that moved in 6 days, with all 152 review acts,
  `hasNextPage: false`, at cost 1 point** — against 27 for the full walk. It is
  the transport the scan already uses, so it needs nothing new. Caps measured
  live: paging stops at **1000 results**, the index is eventually consistent, and
  `updated:>=` is inclusive. That cap is the constraint to design against —
  above 1000 moved pull requests the per-repository walk has to come back.
- **The write is now the expensive half, not the fetch.** From
  [Whether two processes can write this store safely](./0026-two-writers-one-store.md):
  `writeCensus` ends with `DELETE FROM contributor` plus a **full-corpus**
  `RECOMPUTE_CONTRIBUTORS` (`src/store.ts:967-968`), ~3.1ms warm over all 2067
  pull requests and 3565 reviews, **paid once per project** — ~60ms of the
  census's 92ms of total write-lock time. A 1-PR project cost 9.53ms, *more* than
  pok-auctions' 314. So an incremental census that writes a five-row delta still
  pays a full-corpus rescan per project. Either hoist it out of the per-project
  transaction or make it incremental; deciding that belongs here, because it is
  the same decision as "what replaces the full replace".
- **Idempotency is now load-bearing rather than theoretical.** `search` is
  index-backed and eventually consistent, and the margin means overlapping
  windows are deliberate, so the same review *will* be fetched twice. That is
  exactly the "must not double its review acts" problem in the question above,
  and it decides whether `census_review` gains a key.
- **Do not split `writeCensus` for concurrency's sake** — 0026 measured the whole
  census holding the write lock for 92.2ms total, worst single transaction
  9.53ms, with no torn reads observable. Transaction granularity is free to be
  chosen for correctness.

## Resolved, built and measured (2026-08-26)

**The census is incremental by default.** Measured live on
`nebulaltd/pok-auctions`, 336 pull requests and 1140 review acts:

| Run | Requests | Points | Wall |
| --- | --- | --- | --- |
| First, whole | 4 | 4 | **19.7s** |
| Second, nothing moved | 1 | 1 | **0.68s** |
| 26-day catch-up (170 PRs, 564 acts) | 2 | 2 | 9.5s |
| `--full` again | 4 | 4 | 10.7s |

The catch-up is the load-bearing measurement, because it is the one that could
have corrupted the store: 170 of 336 pull requests re-read with all their review
acts, and the stored totals stayed **exactly 336 and 1140**. Idempotent, in
production, on real data.

### The decisions

- **What replaces the full replace: nothing — the *reader* decides.** `RepoCensus`
  carries `scope`, set by the client that did the reading, and `writeCensus`
  branches on it. `full` replaces, `incremental` merges and is forbidden from
  deleting anything. This is the honest answer to "a pull request the walk no
  longer sees": a bounded read *cannot know*, so it does not get a vote. `--full`
  is the reconciliation pass, and it is the documented answer to a suspect
  history. Rejected: tombstones and generation counters, both of which encode a
  deletion an incremental read never actually observed.
- **A review's identity: none, and it does not need one.** The merge replaces a
  pull request's acts **per pull request** — `DELETE ... WHERE number = ?` then
  insert what the read returned. That keeps `census_review` unkeyed, which the
  sequence-of-acts model requires, and is idempotent because the read always
  returns a pull request's whole review list. Proven by writing the same delta
  three times and by the 170-of-336 live catch-up above.
- **The watermark is its own column, and so is the attempt.** Schema v7 adds
  `census_run.watermark` and `census_run.attempted_at`. `at` now means the last
  **successful** read and a failure no longer touches it — the defect the map
  recorded as *"a failed census keeps its rows but loses its age"* is fixed as a
  side effect. Both columns are added NULL for an existing file rather than
  backfilled from `at`: `at` was overwritten by failures, so it cannot be read as
  a watermark, and a wrong floor is worse than none.
- **The watermark is the walk's start, less five minutes** — not `max(updated_at)`
  and not the walk's *end*. A pull request updated during a 19-second walk may
  already have been paged past, so the end would leave a hole; the five minutes
  are 0024's measured 6s of review-burst lag plus search-index slack. A truncated
  or failed read earns no watermark and leaves the previous one alone: what was
  trusted stays trusted, it just did not move forward.
- **`updatedAt` is a sound floor** — 0024 measured reviews bumping it on 1238 of
  1241 pull requests, so the question this ticket flagged as most likely to
  falsify the approach does not.
- **The fetch is a search, not a walk.** `CENSUS_SEARCH_QUERY` shares its node
  selection with `CENSUS_QUERY` — one constant, so the two ways of reaching a row
  cannot store different shapes — and costs 1 point per page. Above
  `SEARCH_CAP` (1000, measured) the search is abandoned **on its first page**,
  before any of it is believed, and the project is walked whole instead. That is
  detected from `issueCount`, not by paging until it stops.
- **`contributor` is rebuilt once per run, by the engine.** `writeCensus` no
  longer touches it. It was a full-corpus rescan paid per project — ~60ms of the
  census's 92ms of write-lock time — which an incremental write of five rows
  would have paid in full. The cost of hoisting is that a crashed run leaves the
  roster one census behind; it is derived, nothing reads it to make a decision,
  and the rebuild runs in a `finally`.
- **GitLab does not go incremental, and that is the decision rather than an
  omission.** It now **ignores** `since` and always answers `scope: "full"`. Its
  connection is `created_at DESC`, so the only early stop available cuts on
  creation, and "created since X" merged as a delta would stop revisiting old
  merge requests for ever — silently undercounting the reviews the people pages
  are built on. The unsound early stop that was already in the code has been
  deleted rather than left unreachable. The sound version is `updatedAfter:` with
  `sort: UPDATED_DESC`, which needs a live credential to verify; the map already
  tracks that under closing 0025's unauthenticated measurements.
- **A new project still costs its full walk**, so the queue is not made redundant
  by this ticket. What changed is the steady state: a project that has been
  censused once costs one request until it moves.

### Corrected on the way through

**`prq census` was reading `config.projects` while `prq sync` read the tracked
list.** So a project added with `prq projects add` was synced and never censused,
and a deactivated one was censused anyway — both contradicting tracking.ts's own
rule that the table is the only authority. The census now reads
`tracking.projects` like everything else.
