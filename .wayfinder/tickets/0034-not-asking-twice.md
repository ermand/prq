---
id: 0034
title: Not fetching what cannot have changed
parent: map-fetch
type: task
status: closed
assignee: Main
blocked_by: [0028, 0029]
---

## Question

Raised by the driver after 0033 landed: **once a pull request is merged, its rows
are read again on every pass, and nothing about them has changed.** Both halves of
the complaint deserved measuring rather than assuming, because one of them turned
out to be already solved and the other turned out to be worse than described.

## What was actually true (measured 2026-08-26)

- **The incremental census already never re-reads a merged pull request**, unless
  it genuinely moved. `search(… updated:>=)` returns what changed and nothing
  else, and a comment on a merged pull request *is* a change. That half of 0028
  was doing its job.
- **But every project was still being asked.** The steady state was **34 requests
  and 19.9s of forge time to discover that four pull requests had moved** —
  because the census asked all 32 GitHub projects "anything new?" one at a time.
  Most had nothing to say: at a two-hour floor, **4 of 32 projects had moved**; at
  two days, 10 of 32.
- **`--full` was much worse than that**, and it was the flag whose name invited
  routine use. It re-downloaded every payload — titles, diff stats and fifty
  nested reviews each — for pull requests merged months ago: **124.8s of forge
  time** to change four rows.
- **GitLab was re-reading all 565 merge requests on every single pass**, because
  0028 refused its `updatedAfter` filter as unverifiable. The credential was dead
  then. It is live now.

## What was built

### One request to rule out a whole fleet

`CENSUS_PROBE_QUERY` — a search across every project that shares a floor,
selecting nothing but a number, an instant and a repository name.

| | Requests | Points | Forge time | Wall |
| --- | --- | --- | --- | --- |
| Steady state before | 34 | 32 | 19.9s | 25.1s |
| **Steady state now** | **3** | **1** | **1.33s** | **2.0s** |

One probe (814ms) rules out 32 GitHub projects; two GitLab reads confirm nothing
moved. **15× fewer requests, 32× fewer points, 15× less time on the forge.**

Three rules keep it sound, and the first is the one that matters:

- **A probe never advances a watermark.** The search index is eventually
  consistent, so a pull request updated seconds ago may be missing from it. If a
  probe that missed one were allowed to move the floor, that pull request would be
  skipped for ever. Only a read that actually looked at a project moves its floor,
  so a probe can only ever cost an extra pass, never a lost row.
- **Each project is judged against its own watermark**, not the shared floor one
  search has to use — which is why the probe reports the newest instant per
  project rather than a set of names.
- **A probe past the search cap rules nothing out**, and a fleet of one is not
  probed at all: the probe would cost exactly what reading it costs.

### `--full` split into `--reconcile` and `--rebuild`

The old flag conflated two jobs at wildly different prices. Named separately:

| | Requests | Points | Forge time | Wall |
| --- | --- | --- | --- | --- |
| `--reconcile` | 43 | 41 | **21.0s** | 23.2s |
| `--rebuild` | 44 | 42 | 124.8s | 3m39s |

`--reconcile` is what people actually want from "full": it finds out **what
disappeared** without re-reading what did not. That works because those are two
different questions, answered by two different requests:

- **`CENSUS_INDEX_QUERY`** walks every project for numbers and instants only.
  Measured back to back on a 336-pull-request project: **0.66s a page against
  4.43s** for the same page carrying payloads, for the same one point. Knowing
  which numbers still exist is the one thing a watermark-bounded read cannot work
  out — and the one thing that needs no payload at all.
- **The probe** then decides which of them to actually read.

Splitting them is what took the reconcile from 73 requests to 43: the sweep still
visits all 34 projects, while only the movers are read.

`store.pruneCensus` is the only operation in the store that removes history on
purpose. It refuses an empty `keep` list outright — a walk that returned no
numbers is far likelier to be a broken walk than a project that lost every pull
request it ever had — and a truncated index is discarded rather than trusted, for
the same reason.

### GitLab, finally incremental

0028 refused `updatedAfter` because it could not be verified while the driver's
glab credential was expired. It is live again, so it was verified, authenticated,
against the real 329-merge-request project:

- `updatedAfter` filters: **329 → 60 → 0** as the floor moves forward.
- `sort: UPDATED_DESC` orders by update rather than creation, which is what makes
  the early stop sound — cutting on creation order silently stops revisiting old
  merge requests and drifts every review count downward for ever.
- The whole census selection with the filter and the sort scores **71 of the 250
  complexity ceiling**, and `queryComplexity` is now selected on every census
  response: free, and the only pre-execution cost signal either forge offers.

A GitLab project that has not moved now costs one small request instead of ~6
pages of merge requests that were merged months ago.

## The sync was left alone, deliberately

The other half of the driver's request. It needs no change, and the reason is
structural rather than a judgement call:

- **The scan has never fetched a merged pull request.** It is `is:pr is:open`, and
  `query.test.ts` asserts it. A merged pull request leaves the set, which is
  exactly how `left` is detected.
- **It cannot be narrowed by `updated:>=` either.** The board needs the whole
  current open set, because the thing it reports is what *disappeared*, and an
  updated-since filter cannot distinguish "did not move" from "gone" — the one
  distinction the board exists to make.
- It costs 2 requests and 4 points per provider. There is nothing here to save.

## What this cost in complexity, honestly

Three new queries, one new store method, one new engine sweep, and one flag became
two. The steady-state path gained a request that usually saves 31, and the
reconcile path gained a sweep that replaces a rebuild costing six times as much.
`bun run check`: 579 tests green.

The one thing deliberately *not* built: skipping the read for a project whose
index already proves nothing moved. The index carries `updatedAt`, so it could —
but it would need a second definition of "unchanged" alongside the probe's, and a
ruling on whether an index walk may advance a watermark. Running the probe
alongside the sweep gets the same saving with no new concept.
