---
label: wayfinder:map
title: A fetch layer that cannot bombard a forge
---

# A fetch layer that cannot bombard a forge

## Destination

One durable, background-drained queue owning **every** request prq makes to
GitHub and GitLab, with an **incremental census** on top of it — built in place
and verified against the live forges. Reaching the end means: a census
re-fetches only what moved; a throttle is classified rather than collapsed into
`GitHub returned 403`; the walk backs off and later resumes from a checkpoint
instead of discarding rows; and no future feature can bombard a forge without
going through the queue. It ends on a measured before/after — requests, points
and wall time for a full and an incremental census, and a throttle **survived**
rather than reported.

**Reached 2026-08-26**, with two of its own clauses corrected by the work — which
is what carrying execution into a map is for:

- **The queue does not own every request; the *pacer* does.** A choke point that
  everything has to be routed through is a choke point features can forget to
  use. `src/pace.ts` sits inside the two HTTP paths instead, so a queued census,
  an interactive sync and anything added later are all held to half a provider's
  minute whether or not they were queued. The queue kept the narrower job it is
  good at: work nobody is watching.
- **There is no checkpoint, and no daemon.** A work item is one project's read,
  so the resume point is the watermark that already exists — no opaque cursor is
  ever persisted — and a short-lived `prq drain` that claims what it can and exits
  does everything a resident process would have, without a lifecycle, a lock or a
  laptop-sleep story.
- **A throttle was not survived, because none arrived and none was
  manufactured.** Forcing one would have meant burning a rate-limit bucket shared
  with every other tool on the machine — the exact behaviour this map exists to
  prevent. What is on the record instead: two failure classes handled live, all
  seven measured shapes classified under test, and a duty cycle whose whole
  purpose is that the throttle does not happen.

This is a second map beside
[Build-ready spec for a read-only PR review TUI](./map.md), not a widening of
it. That map's destination is the board and its spec; this one's is the traffic
underneath. Its still-open frontier is unrelated, with one exception recorded in
Notes.

## Notes

- **Domain**: rate-limit engineering against two forge APIs; durable work
  queues; SQLite concurrency. The tool already exists — this is a change in
  place, not a greenfield design.
- **Execution is carried into this map.** Each ticket resolves a decision *and*
  moves the code, verified against live GitHub and GitLab. Settled while
  charting on 2026-08-26, matching the 2026-08-04 override on the other map.
- **Skills every session should consult**: `/grilling` and `/domain-modeling` by
  default; `/research` for the research tickets; `/prototype` for the prototype
  ticket.
- **Settled while charting (2026-08-26)**:
  - **The census is the load; the sync is not.** Both facts are measured below.
  - **A background worker draining a durable, SQLite-backed queue.** This
    **reverses** the other map's out-of-scope line *"Background daemon and
    desktop notifications — v1 is a TUI you open"*. The reversal is narrow and
    it is safe: that rule protects the board's *"since I last looked"* baseline,
    and the census has its own tables, its own command and no diff — `domain.ts`
    never learned about it. Scheduling the census costs nothing the other map
    ruled on. **Notifications are not part of the reversal** and stay out of
    scope.
  - **Both providers, one queue.** The `ProviderClient` / `CensusClient` seam
    already exists, and GitLab has measured walls of its own: a 250-complexity
    ceiling, a server-side timeout on `gitlab-org/gitlab` returned as HTTP 200
    with 51 `errors[]` entries, and a token that has expired mid-operation. A
    GitHub-only queue would grow a parallel mechanism for the second provider.
- **Measured while charting — do not re-litigate**:
  - ~~**One HTTP path, no retry, no backoff, no `Retry-After`.**~~ Still one HTTP
    path per provider, and still no retry, no backoff and no `Retry-After` — but
    it is no longer unwatched. `post()` and `graphql()` record every request
    through `src/traffic.ts` as of
    [0027](./tickets/0027-record-a-throttle.md); a 403 or 429 still falls
    straight through to `GitHub returned 403`, and now says so in a row.
  - ~~**Rate-limit telemetry is already collected and thrown away.**~~ **Kept
    since 0027.** `rateLimit { cost, remaining }` still gates nothing, but the
    headers do reach `forge_request`, and the declared cost is computed before
    sending rather than read back afterwards.
  - **The primary budget is not the wall.** Live at charting time: GraphQL
    `5000/5000`, core `4999/5000`. A whole census measured ~55 points, so
    exhausting 5000 would take ~90 censuses in one hour. **Named on 2026-08-26:
    the wall is the secondary CPU-time rule, and it cannot be observed** — see
    the first decision below.
  - **No throttle has ever been recorded.** `census_run.failed` is NULL for all
    20 projects; zero truncations; the last census ran `2026-08-20T13:15Z`.
    Whatever fired was never persisted, which is itself a finding.
  - ~~**The census re-walks everything, every run.**~~ **Fixed by
    [0028](./tickets/0028-incremental-census.md).** It was 2181 pull requests and
    3565 review acts, ~55 pages, ~2m21s, because `writeCensus` was a full replace
    scoped to `(provider, repo)`. The write now merges when the reader says the
    read was bounded, so the steady state is one request per project.
  - ~~**A failed census keeps its rows but loses its age.**~~ **Fixed by 0028**:
    `at`, `attempted_at` and `watermark` are three columns as of schema v7, and a
    failure moves only the middle one.
  - **The sync is 2 GraphQL requests per provider**, run 29 times in 7 days.
    **Corrected 2026-08-26**: at cost **2** each, not 1, so 4 points per
    provider — measured in 0023, computed in `scanCost`, and now recorded on
    every request. It cannot be the throttle source unless something re-fires it.
  - **HTTP caching is not available on the current transport, and now for a
    measured reason.** GitHub's `POST /graphql` emits no `etag`,
    `last-modified` or `cache-control`, and ignores `If-None-Match` *while
    charging for the request*. GitLab's GraphQL POST does emit an ETag and then
    ignores `If-None-Match`. Settled by
    [Whether a request can be free](./tickets/0024-conditional-requests.md),
    which also refused the REST alternative and handed over the mechanism that
    replaced it.
- **One ticket on the other map is now downstream of this one.**
  [Failure handling and retry on a sync](./tickets/0009-refresh-and-caching.md)
  asks whether a 502 is retried, with what backoff, and whether failures are
  recorded. Retry policy for *all* traffic is settled here, by
  [How a throttle is classified](./tickets/0030-throttle-classes.md). Whoever
  picks up 0009 should read that first and answer only the sync-facing UX half.

## Decisions so far

<!-- one line per closed ticket: enough to judge relevance, then open the link -->

- [What GitHub's rate limits are, and which signal names them](./tickets/0023-github-limits-and-signals.md)
  — **the wall is the secondary CPU-time rule and it is invisible**: 90s of CPU
  per 60s real time, of which 60s may be GraphQL, and GitHub states there is no
  way to check it. `performCensus` runs ~140s of response time over 141s real,
  ~99% of the allowance continuously — which is why the primary budget read
  `5000/5000` while the driver was throttled. So pacing must be **conservative
  by construction**, not reactive on `x-ratelimit-remaining`. A GraphQL timeout
  is billed at **declared cost + 10** (105→115 twice, 2→12) with zero bytes
  returned, so halving a page cuts the next failure's cost linearly to a floor
  of 11; prq's real census page is cost 1, so a page timeout costs 11. The ~10s
  502 is **not** a rate limit and not a clock — an identical query failed
  identically after 60s, four times, while a cost-3 query returned 200 at
  14.11s — so it belongs in the query-shape path, never the backoff path.
  **Status alone cannot classify**: `retry-after` appeared on none of seven live
  shapes, a 403 rate limit carries a *degenerate* header set
  (`limit 0, used 0, remaining 0`) and a JSON body rather than the HTML
  `post()` assumes, and `x-github-request-id` is the only signal present on all
  seven. Corrects research note 0001b's mechanism for the 502.
- [Whether a request can be free](./tickets/0024-conditional-requests.md)
  — **both halves refused, and the refusal produced the incremental
  mechanism.** A GitHub 304 *is* free (8 conditional GETs held `used` at 76),
  but a REST census is 2215 requests against 34 GraphQL pages, 65:1 and ~27
  minutes; and the ETag probe would buy **zero** points once the mechanism below
  exists. GraphQL has no conditional request, proven by exhaustion. What it has
  instead: **one `search(type: ISSUE, "… is:pr updated:>=<date>")` returned all
  81 pull requests that moved in 6 days with all 152 review acts at cost 1**,
  against 27 for the full walk — the same transport the scan already uses.
  **Reviews do bump `updated_at`** (1238 of 1241 measured), but bursts of
  `COMMENTED` reviews coalesce into one bump, so a watermark at exactly
  `max(updated_at)` would permanently skip trailing members: 6s is the measured
  floor, 5 minutes the recommended margin. Search paging caps at 1000 results.
  **"Cache" therefore collapses into "the store already is the cache."**
- [What GitLab's limits are, and how a throttle differs from a timeout](./tickets/0025-gitlab-limits-and-signals.md)
  — **no points budget at all**: requests per minute in one bucket shared by
  REST and GraphQL, 2000/min authenticated, plus a second 2000/min ceiling per
  IP shared with `gh` and any agent on the machine. The complexity ceiling is
  **per request and static** — two score-181 queries in one window both passed,
  362 against a limit of 250. **0019 was wrong that GitLab has no cost signal**:
  `queryComplexity { limit score }` is returned pre-execution on every
  non-rejected response, so adaptive page sizing is possible and the hard-coded
  `first:50` can go. **Status is decisive and the modes do not overlap**: 429
  throttle; 200 + `errors[]` + *no* `data` key + 34ms = complexity rejection;
  200 + `errors[]` + *partial* data + ~30s = timeout; 401 and 403 terminal;
  **503 Gitaly exhaustion is the only retryable class** (clean 200 eight seconds
  later). A 304 is **not** free here — `ratelimit-observed` increments and
  `x-runtime` is unchanged — the opposite of GitHub. The 429 body is
  `text/plain`, never JSON. And a dead token's 401 is metered against the
  **500/min unauthenticated per-IP** bucket, so retrying one burns budget shared
  with every other tool. Measured unauthenticated: the driver's `glab`
  credential expired `2026-08-21T14:51:14+02:00` and is dead now.
- [Whether two processes can write this store safely](./tickets/0026-two-writers-one-store.md)
  — **yes, and the danger is elsewhere.** WAL is set in code
  (`src/store.ts:602`), but `busy_timeout` is **per-connection** and
  `bun:sqlite` defaults it to 0, so a drainer not opened through `Store.open`
  inherits no retry — and because `bun:sqlite` is synchronous, a 5s
  `busy_timeout` is a 5s **freeze of the JS thread**, not a background wait.
  `db.transaction()` emits DEFERRED `BEGIN`, and a read-then-write transaction
  fails with **`SQLITE_BUSY_SNAPSHOT` (errno 517), which no `busy_timeout` ever
  retries** — only `BEGIN IMMEDIATE` fixes it, and both errnos carry the
  identical message. **No torn reads**: 2700 reads across a deliberately stalled
  1231ms replace saw only the before and after states, never zero. **The lock is
  held for tens of milliseconds** — 92.2ms total for a whole 20-project census,
  worst single 9.53ms — so `writeCensus` must *not* be split for concurrency.
  The real cost is a **global recompute**: a 1-PR project cost 9.53ms, more than
  the largest, because `writeCensus` ends with `DELETE FROM contributor` plus a
  full-corpus rescan, ~60ms of the 92ms, paid 20 times per run. An incremental
  census writing a five-row delta still pays it unless it is hoisted or made
  incremental.
- [Record what a throttle actually said](./tickets/0027-record-a-throttle.md)
  — **built and live.** Every request to either forge now leaves a row in
  `forge_request` (schema v6): status, allowlisted headers, declared cost, ms,
  and on a failure the first 500 bytes of the body. `src/traffic.ts` is the
  observation seam; the two HTTP paths write through it, so no future caller can
  fetch unseen. Nothing classifies, retries or paces — that is still 0030's.
  Four live shapes are recorded, two forced cheaply: a GitHub 401 (**no
  `x-ratelimit-*` at all** — an eighth shape for 0023's table), a real sync
  (remaining 4967 → 4965), a real 4-page census (**cost 1 per page, 8.90s on one
  of them**, against the ~10.7s 502 boundary), and a GitLab 401 that came back
  billed to `throttle_unauthenticated_api` with 499 of 500 left — reproducing
  0025's per-IP finding from code rather than from a probe. Declared cost is now
  computed before sending (`pointCost` in `src/query.ts`, pinned to all eight of
  0023's measured rows), which also settles the map's "2 points per sync" line
  above: **it is 4 per provider**.
- [How a census becomes incremental without losing what disappeared](./tickets/0028-incremental-census.md)
  — **built, and the biggest lever on the map is pulled.** A second census of a
  336-PR project is **one request, one point, 0.68s** against 4 requests and
  19.7s for the first; a 26-day catch-up of 170 pull requests and 564 review acts
  cost 2 requests and left the stored totals at exactly 336 and 1140, which is
  the idempotency proof. The fetch is `search(type: ISSUE, "… updated:>=")`
  sharing its node selection with the full walk; above the measured 1000-result
  cap the search is abandoned on its first page and the project is walked whole.
  The write no longer decides: `RepoCensus.scope` is set by the reader, `full`
  replaces and `incremental` merges — a bounded read cannot tell a quiet pull
  request from a deleted one, so it gets no vote, and `prq census --full` is the
  reconciliation pass. Reviews merge per pull request, which keeps
  `census_review` unkeyed. Schema v7 splits `at`, `attempted_at` and `watermark`,
  which also fixes *"a failed census keeps its rows but loses its age"* above.
  `contributor` is rebuilt once per run instead of once per project. **GitLab
  stays whole on purpose** — its connection is `created_at DESC`, so the only
  early stop available would silently stop revisiting old merge requests.
- [How a throttle is classified, and what each class does](./tickets/0030-throttle-classes.md)
  — **six classes, and the two the ticket listed first collapse into one.**
  `src/throttle.ts`: `throttled` waits a **stated** interval up to 15s and
  otherwise reports — a throttle that names no interval is never guessed at;
  `too-fat` **halves the page** to a floor of 25 and never waits, because an
  identical query 502'd identically four times 60s apart while `first: 25`
  returned 200 in 5.88s; `denied` and `broken` do nothing; `transient` backs off
  500ms doubling with jitter, three attempts; `cancelled` propagates at once.
  Retries are priced in **points** — a failed GitHub attempt costs `declared + 10`
  against a 40-point budget, GitLab's cost nothing because it bills a flat
  request — so one policy runs on two price models. The split the ticket asked
  about is structural: provider-wide classes are handled inside the transport,
  `too-fat` is handed back to the walk, because only the walk owns a page size.
  Verified live: `denied` in one attempt, `transient` in three with backoff, both
  printed on stderr as they happened. **A live 502 could not be forced with prq's
  own query** — `CENSUS_QUERY` at `first: 100` against `golang/go` returned 200 in
  1.5s at cost 1 — so the execution wall is not close today; the mechanism is
  loaded for whoever enriches the census selection.
- [What a work item is, and what the queue promises](./tickets/0029-queue-contract.md)
  — **the map's own premise inverted, and everything got smaller for it.** The
  thing that stops prq bombarding a forge is **not the queue**: it is
  `src/pace.ts`, which sits inside the two HTTP paths and holds prq to **half** of
  a provider's documented allowance — 30s of response time per rolling minute,
  computed from the request log 0027 already keeps, so there is no counter to
  drift and no new state. Queued work, an interactive sync and anything a future
  feature adds all pass it. The queue then answers a much narrower question: what
  happens to work nobody is watching. A **work item is one project's read**, so no
  cursor is ever checkpointed — the watermark is the resume point — and
  at-least-once is safe because 0028's write is idempotent. **The interactive sync
  does not go through the queue**: four points with a human waiting, accounted and
  paced, which is what the rule actually required, so there are no priority
  classes and nothing can starve. Verified live: the pacer **waited 11.2s** before
  the tenth request of a back-to-back full run.
- [What the drainer is, and how it starts and stops](./tickets/0031-drainer-lifecycle.md)
  — **there is no daemon, and that is the answer.** `prq drain` claims what it can
  and exits; `prq census` enqueues and then does the same, so somebody who
  installed nothing sees the behaviour they always had. Two of the reasons the
  daemon was charted have since evaporated: 0028 removed the long-running work,
  and 0029 put the guarantee in the transport. Mutual exclusion is the claim
  transaction — `BEGIN IMMEDIATE`, per 0026 — so two drainers are harmless rather
  than prevented, and a claim from a killed process expires after 15 minutes,
  which is the only cleanup that exists. A `denied` credential at 04:00 costs one
  request per project and drops the job. **The board is still never synced in the
  background**, enforced by there being exactly one job kind.
- [A throttle survived and an incremental census measured](./tickets/0033-verify-the-fetch-layer.md)
  — **the destination, measured on the driver's real 34 projects.** Cold, with
  watermarks cleared: 44 requests, 42 points, **124.8s of forge time in 3m39s**.
  Incremental immediately after: 34 requests, 32 points, **19.9s in 25.1s**, four
  pull requests re-read, and the row totals identical at 2486 and 3671. Forge time
  6.3× down, wall 8.7× down, **points barely moved (42 → 32) — which is 0023's
  finding landing: points were never the constraint.** The cold run is *slower*
  than the old 2m21s baseline on purpose: that run spent ~140s of forge time in
  141s of wall, ~99% of the invisible allowance, and this one spends 57%. A census
  killed with SIGTERM after 50s resumed on 23 further requests instead of 44 and
  ended on the same row counts, with one job correctly parked behind its stale
  claim. Reads during the largest write saw the previous census whole, never an
  empty one. **No real throttle arrived and none was manufactured** — forcing one
  would have burned a shared per-IP bucket, which is the behaviour this map
  exists to stop; `denied` and `transient` are on the record live, and the rest by
  test against the measured shapes. **The measurement falsified one thing**: the
  clock started before the pacing wait, so `ms` counted prq's own waiting as forge
  time and the pacer read it back as spend — fixed, and every `ms`-derived number
  on this map was taken afterwards.
- [Not fetching what cannot have changed](./tickets/0034-not-asking-twice.md)
  — **the steady state is now 3 requests, 1 point and 1.33s of forge time for 34
  projects**, against 34 requests, 32 points and 19.9s. Raised by the driver, and
  half of it was already solved: the incremental census never re-read a merged
  pull request. What it *did* do was ask all 32 GitHub projects whether anything
  had changed, when at a two-hour floor **4 of 32 had moved**. One
  `search(repo:… repo:… updated:>=)` at cost 1 answers that for the whole fleet
  in 814ms, and **a probe never advances a watermark** — the search index is
  eventually consistent, so only a read that looked at a project may move its
  floor. `--full` split into `--reconcile` (43 requests, **21.0s**) and
  `--rebuild` (44 requests, 124.8s), because "what disappeared" and "what changed"
  are different questions: an index page of numbers and instants costs **0.66s
  against 4.43s** for the same page of payloads. **GitLab is incremental at last**
  — `updatedAfter` with `sort: UPDATED_DESC`, verified authenticated (329 → 60 → 0
  as the floor moves, complexity 71 of 250), which closes the gap 0028 had to
  leave open and stops it re-reading 565 merge requests every pass. The sync was
  left alone on purpose: it is `is:open`, so it has never fetched an archived pull
  request, and it cannot be narrowed without losing `left`.

## Not yet specified

- ~~**Raising the ceiling instead of respecting it.**~~ **Ruled out
  2026-08-26** — moved to Out of scope. The premise was that more budget helps;
  0023 measured that the binding limit is the invisible CPU-time rule, so a
  second token or a GitHub App buys points, and points were never the
  constraint.
- **Whether the census command survives the drainer.** If the queue keeps
  history continuously fresh, `prq census` becomes a way to enqueue rather than a
  way to walk, and the ~2m21s foreground run may have no reason to exist. Hangs
  on the drainer existing.
- **Whether the board sync joins the drainer.** Automatic syncing would move the
  diff baseline without the driver asking, which is exactly what the other map's
  *"sync is an explicit act"* rule forbids. The queue makes it *possible*, which
  is not an argument that it should happen. Hangs on the drainer's shape.
- **Cursor paging past a wall too big to walk.** Inherited from the other map's
  fog: GitLab's complexity ceiling caps one page, and `gitlab-org/gitlab` (3068
  open MRs) times out server-side on the rich selection regardless of page size.
  Sharper after 0025: the ceiling is **per request and static**, and
  `queryComplexity { limit score }` reports the score pre-execution, so page
  size can be *computed* rather than guessed and the hard-coded `first:50` has no
  reason to survive. Durable checkpoints are the other missing half. Still not
  ticketed because a thinner field set for huge projects is a separate call.
- ~~**What `census_run.at` means once a census is incremental.**~~ **Answered by
  [0028](./tickets/0028-incremental-census.md)**: it took three columns, not one
  and not two. `at` is the last successful read, `attempted_at` the last attempt,
  `watermark` the instant the history is trusted through. Schema v7.
- **Whether the queue should defend against traffic prq does not own.** Sharper
  after 0023 and 0025, and worse than charting assumed: GitLab enforces a second
  2000/min ceiling **per IP**, shared with `gh` and with any coding agent on this
  machine, and GitHub's binding CPU-time rule is per user across every tool
  holding that token. So prq can be a perfect citizen and still be throttled by
  its neighbour, and it cannot see the neighbour's traffic. Too coarse to ticket
  until somebody decides whether prq should degrade politely or simply report it.
- **Closing the GitLab measurements taken unauthenticated.** 0025 was measured
  with a dead credential, so the authenticated 2000/min bucket and the Free-tier
  specifics are still cited from 0019 or from source rather than observed. Each
  gap in that file names the command that closes it.
  **Partly closed 2026-08-26**: the credential is live again, and
  [0034](./tickets/0034-not-asking-twice.md) used it to verify the two things that
  were blocking work — the **250** complexity limit, observed on a real census
  query scoring 71 against it, and `updatedAfter` with `sort: UPDATED_DESC`, which
  made the GitLab census incremental and stopped it re-reading 565 merge requests
  every pass. What is left is the rate-limit bucket arithmetic, which needs a
  throttle nobody wants to provoke.

## Out of scope

<!-- ruled beyond the destination; closed, never graduates -->

- **Desktop notifications.** The daemon reversal is about draining a queue and
  nothing else. A background process that also *tells you things* is a different
  feature and the other map's ruling stands.
- **Any write to a forge.** Inherited and unchanged: prq reads.
- **Hosting prq, or storing tokens anywhere.** Credentials come from spawning
  `gh` and `glab`; the store is local `bun:sqlite`. A queue does not change that.
- **GitHub Enterprise Server hosts and multiple accounts.** One authenticated
  account per provider. Note this is distinct from the *multi-token* idea in the
  fog above, which is about budget rather than about identity.
- **A general-purpose job framework.** The queue exists to pace forge requests.
  Retries of arbitrary work, cron expressions, and a plugin surface are not in
  its job description.
- **Raising the ceiling instead of respecting it** — a GitHub App installation
  token, or several tokens, to get more budget. **Ruled out on evidence
  2026-08-26**, having been charted as fog the same day:
  [0023](./tickets/0023-github-limits-and-signals.md) measured that the binding
  limit is the invisible secondary CPU-time rule, not the 5000-point primary
  budget. More tokens buy points, and points were never the constraint. This
  returns only if the destination is redrawn.
