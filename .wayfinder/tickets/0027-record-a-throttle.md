---
id: 0027
title: Record what a throttle actually said
parent: map-fetch
type: task
status: open
assignee: ~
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
