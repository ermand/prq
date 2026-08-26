---
id: 0030
title: How a throttle is classified, and what each class does
parent: map-fetch
type: grilling
status: closed
assignee: Main
blocked_by: [0023, 0025, 0027]
---

## Question

`post()` collapses every remote failure into one of four strings
(`src/github.ts:114-138`). That is why the throttle the driver hit left no
usable trace. Blocked on the documented signals, the GitLab signals, and on
having captured a real failure with its headers intact.

Resolve:

- **The classes.** At minimum: primary budget exhausted (wait until a known
  reset), secondary limit (obey `Retry-After`, then back off), execution-budget
  502 (waiting cannot help — only a thinner query or a smaller page can),
  HTTP 200 with partial `errors[]` (already refused, correctly), credential
  expired or revoked (retrying is pointless and it has happened to the driver's
  GitLab token mid-operation), and genuine transient network failure. Decide
  whether that list is right and whether any two classes collapse.
- **What each class does**, precisely: how long, how many attempts, with what
  jitter, and what the ceiling is. A backoff with no ceiling is a hang.
- **Whether a class is a property of the request or of the provider.** A 502 on
  the census query means the *query* is too fat; a secondary limit means the
  *provider* wants everybody to slow down. The first should shrink a page size,
  the second should pause the whole drainer. Getting these the wrong way round
  means either hammering a wall or throttling work that would have succeeded.
- **What a refusal still refuses.** The rule that must survive: a partial scan is
  never committed as a baseline, and a partial census never replaces good
  history. Retry must not become a way to accumulate a partial result across
  attempts and commit it as whole.
- **What the driver sees.** During a backoff in a foreground command, and after
  a drainer has been waiting for twenty minutes with nobody watching. A silent
  pause and a hang are indistinguishable from the outside.
- **Whether a cancelled operation and a backing-off one are the same thing.**
  `signal?.throwIfAborted()` already guards between pages. A Ctrl-C during a
  15-minute sleep must be immediate, not deferred to the next attempt.
- **Where this leaves
  [Failure handling and retry on a sync](./0009-refresh-and-caching.md)**
  on the other map — it asks the 502-retry question for the sync specifically.
  Answer it here for all traffic and say so on that ticket, or explicitly leave
  the sync-facing UX half to it. Do not answer it twice.

## Resolved and built (2026-08-26)

### Six classes, and one of them is a collapse

`src/throttle.ts`. The list in the question was right except for the first two,
which **collapse**: GitHub documents 403 and 429 interchangeably for primary
*and* secondary limits, and the only thing a client does differently between them
is wait a different number of seconds — which comes off the response, not off the
class. So:

| Class | Means | Does |
| --- | --- | --- |
| `throttled` | slow down, whoever you are | waits the **stated** interval if it is ≤ 15s; otherwise reports |
| `too-fat` | this request asked for too much | **halves the page**, floor 25, never waits |
| `denied` | credential expired, revoked, or never allowed | nothing. Reports |
| `transient` | the request did not really happen | 500ms, doubling, ±250ms jitter, 3 attempts |
| `broken` | prq asked a question the forge refuses | nothing. Reports |
| `cancelled` | the driver pressed Ctrl-C | propagates immediately |

### The decisions behind the table

- **A throttle is never guessed at.** If the response states no interval —
  no `retry-after`, no `*-ratelimit-reset` — it is **reported**, not slept on.
  GitHub's documented minimum for a secondary limit is a minute, which is past
  the ceiling anyway. Sleeping on a number nobody sent is how a client hammers a
  wall it cannot see, and 0023 measured that the binding wall is invisible.
- **The ceiling is 15 seconds, and it is deliberately low.** A silent pause is
  indistinguishable from a hang, and reporting is now *cheap*: since 0028 the
  census is incremental, so a run that stops early loses nothing but the rest of
  the run and the next one resumes from the same watermark. The drainer
  ([0031](./0031-drainer-lifecycle.md)) is the caller that should be allowed to
  wait for minutes, and this ceiling is the thing it raises.
- **Class is a property of the request or of the provider, and the split is
  structural, not conventional.** Provider-wide classes are handled *inside* the
  transport, which owns the connection. `too-fat` is handed back out, because the
  transport does not own a page size — the walk does. That is why `thinning()`
  wraps the page fetch in the walks and nothing else can accidentally sit in the
  backoff path.
- **Retries are denominated in points, not attempts** — 0023's recommendation,
  implemented: `RETRY_POINT_BUDGET` is 40 and a failed GitHub attempt costs
  `declared + 10`. prq's cost-1 census page has room for all three attempts; a
  hypothetical 105-point query degrades after the first. GitLab bills a flat
  request whatever happens, so its attempts are bounded by count alone. One
  policy, two prices, exactly as 0023 asked.
- **What a refusal still refuses is unchanged, and retry cannot launder it.**
  Every retry re-issues the *same page* and discards the failed attempt entirely;
  nothing accumulates across attempts. A partial scan is still never committed as
  a baseline, and a partial census still never replaces good history — verified by
  the existing tests, two of which had to be rewritten precisely because a 502
  now *succeeds* by thinning rather than failing.
- **What the driver sees:** `prq sync` and `prq census` install a talkative sink
  that prints every failed attempt — class, attempt number, stated `retry-after`,
  detail — on stderr as it happens. The dashboard does not, because stderr lands
  on top of a painted screen; that is the remaining half of
  [0009](./0009-refresh-and-caching.md).
- **Cancelled and backing-off are not the same thing**, and the wait is abortable:
  `sleep` rejects on abort rather than deferring to the end of the interval, and
  it always rejects rather than throwing synchronously so a caller need not guard
  the call site as well as the await.
- **[0009](./0009-refresh-and-caching.md) has been updated** with what this
  ticket answered for it and what is left: the sync-facing UX half only.

### Verified

Live, cheaply, both on the real transport:

- **`denied`** — a bad `GITHUB_TOKEN` against a real census: one attempt, no
  retry, `failure: denied` in `forge_request`, one line on stderr, exit 1.
- **`transient`** — the same census through a dead proxy: **three** attempts with
  backoff, each recorded and printed, then reported. Total 2.4s.

By test, against the real transport with a stubbed `fetch`: a 502 walking
`100 → 50 → 25` and then succeeding; the floor holding at 25; every other class
passing straight through `thinning`; the classifier over all seven live shapes
0023 and 0025 measured; and an abort landing during a 30-second wait in under a
second.

**A live 502 could not be forced with prq's own query, and that is a finding.**
`CENSUS_QUERY` at `first: 100` against `golang/go` — 3309 pull requests, the
repository 0023 used to reproduce the 502 reliably — returned **200 in 1.5s at
cost 1**. 0023's reproduction needed an extra `timelineItems` connection. So prq's
current query shape is nowhere near the execution wall; the mechanism is loaded
for the day somebody enriches the census selection, which is exactly what 0023
warned about.
