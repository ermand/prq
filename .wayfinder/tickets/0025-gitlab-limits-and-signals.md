---
id: 0025
title: What GitLab's limits are, and how a throttle differs from a timeout
parent: map-fetch
type: research
status: closed
assignee: Main
blocked_by: []
---

## Question

The queue owns both providers, so it needs GitLab's walls named as precisely as
GitHub's. Three GitLab failure modes are already measured and must not be
re-derived: a **250-complexity ceiling** that caps one page at 50 merge
requests, a **server-side timeout** on `gitlab-org/gitlab` that arrives as HTTP
200 with 51 `errors[]` entries and partial data, and a **token that expired
mid-operation**. None of those is a rate limit. What is?

Resolve:

- **GitLab.com's documented rate limits** for authenticated API traffic:
  requests per minute per user, any GraphQL-specific limits, and whether the
  complexity ceiling is enforced per request, per minute, or both. Cite the page
  that owns each number.
- **Which headers name a throttle.** `RateLimit-Limit`, `RateLimit-Remaining`,
  `RateLimit-Reset`, `RateLimit-Observed`, `Retry-After` — which are actually
  present on a GitLab.com response, and on which status codes. Read them live;
  documented header sets and shipped ones diverge.
- **How a throttle is distinguishable from the three known failure modes.** This
  is the load-bearing part: the queue must back off from a 429 and must *not*
  back off from a complexity rejection or a query timeout, because waiting will
  never fix either. If the signals overlap, say how they are told apart.
- **Whether GitLab exposes a cost or complexity figure on a successful
  response**, the way GitHub's `rateLimit { cost }` does. Without one, GitLab's
  pacing has no feedback signal and must be conservative by construction.
- **Whether conditional requests exist on GitLab's REST API** and whether a 304
  is free of the request budget. Same question as
  [Whether a request can be free](./0024-conditional-requests.md), asked
  of the other forge, because the answers need not match.

Verify against the driver's own projects
(`albanian-technology-distribution/kesh/kesh-back` and `kesh-front`, both Free
tier) and against a large public one, since tier-gating has already bitten this
project once — `REQUESTED_CHANGES` turned out to be paid-only.

## Resolution

Measured 2026-08-26, **unauthenticated**: the driver's `glab` OAuth credential
is dead (`invalid_grant`, keyring token 401s), `oauth2_expiry_date`
`2026-08-21T14:51:14+02:00`. Authenticated numbers are cited from 0019 or proven
from `gitlab_schema.rb`; every gap is labelled with the command that closes it.

- **No points budget exists.** GitLab meters HTTP requests per minute in one
  bucket shared by REST and GraphQL: 2000/min authenticated per user, 500/min
  unauthenticated per IP, and a second 2000/min ceiling on *all* traffic per IP
  — shared with `gh` and with any agent on the same machine. GraphQL limits are
  complexity 200 unauth / 250 auth, depth 15/20, page size 100, 30s request
  timeout (which binds before Puma's 60s).
- **The complexity ceiling is per request only, and static.** Two consecutive
  score-181 queries in the *same* window both returned 200 — 362 complexity
  accepted against a limit of 200 — so there is no cumulative budget. A
  rejection's `x-runtime` is 34ms: nothing ran. It keys on authentication, not
  on plan.
- **GitLab does expose a cost signal on success, and 0019 is wrong to say
  otherwise.** `{ queryComplexity { limit score } }` returns
  `{"limit":200,"score":3}` live, pre-execution, on every non-rejected response.
  It is GitLab's `rateLimit { cost }`, and it is self-inclusive. Measured: the
  rich 0019 selection at `first:20` scores 181, scalars-only 63, lean
  `first:100` 119, rich `first:40` 209 → **rejected**. So adaptive page sizing is
  possible on GitLab and the hard-coded `first:50` can be replaced by a measured
  margin.
- **No overlap between the failure modes; HTTP status is decisive**, which is
  what [How a throttle is classified](./0030-throttle-classes.md) needed. 429 =
  throttle. 200 + `errors[]` + **no `data` key** + `x-runtime` 34ms = complexity
  rejection → refuse and halve the page. 200 + `errors[]` + **partial `data`
  present** + `x-runtime` ~30s = server-side timeout → refuse and reshape. 401 =
  dead token, terminal. 403 = headerless abuse ban, ≥1h, terminal. **503 =
  Gitaly queue exhaustion and is the only retryable class** — a byte-identical
  query returned clean 200 eight seconds later. The one near-miss, complexity
  versus timeout, splits on a single boolean: partial data present or no `data`
  key at all.
- **Five lowercase `ratelimit-*` headers are present on every response
  measured** — 200, complexity rejection, 304, 401 on both transports, and 503.
  `Retry-After` appears **only** on 429. `RateLimit-Limit` is normalised to a 60s
  window, so the real window is not inferable from the header; use `Retry-After`
  or `RateLimit-Reset`. The 429 body is `text/plain` `"Retry later\n"`, never
  JSON — do not `JSON.parse` it.
- **A 304 is not free on GitLab**, the opposite of GitHub. Three consecutive
  304s advanced `ratelimit-observed` 1→2→3, and `x-runtime` was unchanged on a
  100KB page: the body is computed then discarded. A 304 buys bandwidth only,
  never budget and never server time. `If-Modified-Since` is ignored outright.
  GitLab's GraphQL POST *does* emit an ETag and then ignores `If-None-Match`, so
  the map's "POST therefore no ETag" was wrong about the header and right about
  the outcome.
- **A dead credential's 401 is metered against `throttle_unauthenticated_api`
  at 500/min per IP**, not the 2000/min authenticated bucket. So a retry-on-401
  loop burns a budget shared with every other tool on the machine. That makes
  "credential expired or revoked" a terminal class with evidence behind it
  rather than an assertion.

Full findings, with the commands to close each unauthenticated gap:
[0025-gitlab-limits-and-signals](../research/0025-gitlab-limits-and-signals.md).
