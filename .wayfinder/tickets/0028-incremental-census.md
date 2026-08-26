---
id: 0028
title: How a census becomes incremental without losing what disappeared
parent: map-fetch
type: grilling
status: open
assignee: ~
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
