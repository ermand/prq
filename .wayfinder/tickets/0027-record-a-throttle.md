---
id: 0027
title: Record what a throttle actually said
parent: map-fetch
type: task
status: closed
assignee: Main
blocked_by: []
---

## Question

Nothing to decide here — this exists because the evidence does not exist yet,
and two grilling tickets are blocked on having it.

The driver was throttled on a census. The store has no record of it:
`census_run.failed` is NULL for all 20 projects and the last run is
`2026-08-20T13:15Z`. `post()` (`src/github.ts:95-140`) reads the status and the
body and discards every header, so a 403 became the string
`GitHub returned 403` and then, in a census, `refused()` turned it into a
failure row that was subsequently overwritten by a later successful run. The
throttle is unreproducible from the data prq kept.

Deliberately reproducing it is the wrong move: it burns the driver's budget and
may lock the token out of unrelated work. Instrument instead, so the **next**
occurrence is evidence rather than anecdote.

The work:

- **Capture the whole failure at the one HTTP path.** Status, every
  `x-ratelimit-*` / `RateLimit-*` header, `retry-after`, `x-github-request-id`,
  the first bytes of the body, the request's provider, the query name, and the
  elapsed time. Both providers, since `src/gitlab.ts` has its own `post`.
- **Persist it.** A small append-only table is enough; it must survive the
  process, because a throttle during a 2m21s census is exactly when nobody is
  watching a terminal. Keep it bounded — this is a diagnostic log, not history.
- **Record the successes too, cheaply.** `rateLimit { cost, remaining }` is
  already fetched on every scan page and thrown away
  (`src/github.ts:180-181`). Persisting remaining-versus-time is what turns "we
  got throttled sometimes" into a curve, and it is nearly free.
- **Change no behaviour.** No retry, no backoff, no pacing — those are
  [How a throttle is classified](./0030-throttle-classes.md)'s to
  decide. A failure must still fail exactly as it does today, or this ticket has
  pre-empted a decision that is not its own.
- **Do not leak secrets.** Headers get logged; the `authorization` header must
  not be among them, and remote strings cross the same trust boundary
  `sanitize` already guards.

Done when a forced failure — an invalid token, or a deliberately over-budget
query, both cheap and safe — appears in the table with its headers intact, and a
normal sync leaves a remaining-versus-time trail.

## What the research handed this ticket (2026-08-26)

[What GitHub's rate limits are](./0023-github-limits-and-signals.md) and
[What GitLab's limits are](./0025-gitlab-limits-and-signals.md) measured the
signals live, so this ticket no longer has to guess what is worth capturing:

- **`x-github-request-id` is the only signal present on all seven observed
  failure shapes.** It is the field to persist unconditionally, and the only
  route to reporting a throttle to GitHub.
- **`retry-after` appeared on none of the seven GitHub shapes** — so a capture
  that only records `retry-after` would record nothing. On GitLab it appears
  **only** on 429.
- **Absent headers must not read as zero.** A GitHub 502 timeout carries no
  `x-ratelimit-*` at all, and a 403 rate limit carries the full set but
  *degenerate* — `limit 0, used 0, remaining 0`. Storing a missing header as `0`
  would fabricate an exhausted budget.
- **A 403 rate limit's body is REST-shaped JSON `{message}`**, served by Varnish
  — not the HTML `post()` currently assumes for its error path. Capture the
  content type alongside the first bytes.
- **GitLab returns five lowercase `ratelimit-*` headers** (`limit`, `name`,
  `observed`, `remaining`, `reset`) on **every** response measured, including
  304 and 401. `ratelimit-name` is the field that reveals *which* bucket was
  charged — it is how 0025 proved a dead token's 401 is billed to the
  unauthenticated per-IP bucket. Capture it.
- **A GitLab 429 body is `text/plain` `"Retry later\n"`, never JSON.** Do not
  parse it.
- **A GraphQL timeout is charged at declared cost + 10 points on a response that
  carries no rate-limit headers.** Persisting the *declared* cost of the request
  next to the failure is therefore the only way the spend becomes visible at
  all — and 0023 verified the cost formula reproduces exactly, client-side,
  before sending.
- **`x-runtime` is the discriminator on GitLab**, 34ms for a complexity
  rejection against ~30s for a server-side timeout. Capture it; it is free.

## What was built, and what it measured (2026-08-26)

**Closed.** Both providers record every request; four live shapes are in the
table, two of them failures forced deliberately and cheaply.

### The shape of it

- **`src/traffic.ts`** is the observation seam: `observeTraffic(sink)` installs a
  sink, `recordTraffic(request)` hands one row to it, `captureSignals(headers)`
  allowlists what a response said. It classifies nothing and retries nothing —
  [0030](./0030-throttle-classes.md)'s decisions are untouched. With no sink
  installed the whole thing is one null check, which is why the 506-test suite
  did not need to learn about it.
- **One row per HTTP request, written at the two HTTP paths**, so no future
  caller can fetch without being seen: `post()` in `src/github.ts` and
  `graphql()` in `src/gitlab.ts`. Failures record status, allowlisted headers,
  the first 500 bytes of the body, the elapsed ms and the declared cost; a
  success records the same minus headers and body.
- **`forge_request`, schema v6** — additive, so a v5 file keeps every row.
  Written per request rather than buffered: a throttle inside a 2m21s census is
  exactly when nobody is watching a terminal, and a buffer loses that row to a
  Ctrl-C. Bounded at 5,000 rows (~90 censuses), trimmed every 128 inserts.
- **The sink is installed by whoever owns the store** — `main()` in `src/cli.ts`,
  and `withStore` for the web server, which restores the previous sink only if it
  is still the installed one. A sink outliving its handle is harmless:
  `recordRequest` returns early once the store is closed.
- **`pointCost`, `scanCost` and `censusCost` in `src/query.ts`** compute the
  declared cost before sending, and `src/query.test.ts` pins the formula to all
  eight of 0023's measured rows. This is the only way the spend of a timed-out
  query — declared cost + 10, on a response carrying no rate-limit headers — is
  ever visible.

### Live evidence, all four shapes

| Forced | Status | What was captured |
| --- | --- | --- |
| Bad GitHub token | 401 | `x-github-request-id`, `content-type`, REST-shaped `{"message":"Bad credentials"}` body, declared cost 2 — and **`remaining` null**: a 401 carries no `x-ratelimit-*` at all |
| Real sync | 200 ×2 | `remaining` 4967 then 4965, 969ms and 1011ms — the trail the whole table exists for |
| Real census, 336 PRs | 200 ×4 | cost **1** per page as 0023 measured, `remaining` 4964 → 4961, and **8.90s on page 3** |
| Bad GitLab token | 401 | `ratelimit-name: throttle_unauthenticated_api`, `ratelimit-remaining: 499` of 500, `x-runtime: 0.030746`, `cost` **null** |

Three findings the instrumentation produced on its first run:

- **0025's per-IP finding reproduced independently.** A dead GitLab token's 401
  came back billed to `throttle_unauthenticated_api` with 499 of 500 left, from
  code rather than from a probe. Retrying one of those burns a bucket shared with
  every other tool on the machine.
- **The census page is one field from the 502 path, confirmed from the log.**
  A real page took **8.90s** against the ~10.7s termination boundary, on a
  336-PR project — not the 3309-PR one 0023 measured at 9.32s. This is now
  observable continuously rather than during a probe.
- **A 401 states no budget.** An eighth failure shape for 0023's table, and
  another reason `remaining` had to be nullable: absent, not exhausted.

### Corrected on the way through

- **The sync is 4 points per provider, not 2.** `scanCost(100)` is 2, and a scan
  is two requests. The fetch map's Measured section still says cost 1 each; 0023
  had already caught it, and the arithmetic now lives in `src/query.ts` beside
  the query it describes.
- **`redact` grew a floor.** `gitlabCensus` replaced the token in failure text by
  `split`/`join` with no length guard, so a one-character token turned "GitLab
  returned 429" into "Gi***Lab re***urned 429" — caught by a test whose token
  was `t`. Anything shorter than 8 characters is not treated as a secret, and
  both providers now share the one guard.
