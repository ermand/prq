---
id: 0023
title: What GitHub's rate limits are, and which signal names them
parent: map-fetch
type: research
status: closed
assignee: Main
blocked_by: []
---

## Question

Charting measured that the **primary** budget is not the wall: GraphQL sat at
`5000/5000` while the driver was being throttled, and a whole census costs ~55
points. So something else fired. Name it exactly, from primary sources, and say
which part of it is observable from a response.

Resolve:

- **The full set of limits as of 2026**, primary and secondary, for GraphQL and
  for REST: point budgets, requests per minute, concurrent request ceilings, the
  CPU-time-per-real-time rule, and any limit specific to `search`. Quote the
  numbers and cite the page that owns each.
- **How the GraphQL point cost of a query is computed**, and what prq's two real
  queries actually cost — `SCAN_QUERY` and `CENSUS_QUERY` in `src/query.ts`.
  `rateLimit { cost }` already rides on the scan response; get the census one
  too.
- **Which signals a response carries.** `x-ratelimit-limit/remaining/used/reset/resource`,
  `retry-after`, `x-github-request-id`; 403 versus 429; and whether a GraphQL
  throttle instead arrives as HTTP 200 with `errors[].type: RATE_LIMITED`. State
  which of these are present on *which* failure, because `post()` currently
  reads none of them and the classification ticket depends on knowing what there
  is to read.
- **Which limits are invisible.** If the CPU-time rule cannot be observed before
  it fires, then pacing must be conservative by construction rather than
  reactive, and that changes the queue's design.
- **What a secondary-limit response actually looks like** — status, headers,
  body. If a live example can be obtained safely, capture it verbatim; if not,
  say so and cite the documented shape.
- **Whether the ~10s execution-budget 502 is a rate limit at all.** The other map
  recorded it as a server-side execution budget returning an HTML 502. Confirm
  whether waiting helps, or whether only a thinner query does — the answer
  decides whether it belongs in the backoff path or the query-shape path.

Primary sources only: GitHub's REST and GraphQL rate-limit documentation, the
GraphQL schema's `rateLimit` object, and live responses against the driver's own
token. A secondary write-up of the limits is not an answer.

## Resolution

**The wall is the secondary CPU-time rule, and it is invisible by design.**
Documented at no more than 90s of CPU per 60s of real time, of which no more
than 60s may be GraphQL — and GitHub states plainly that there is no way to
check secondary-limit status. `performCensus` is sequential with no pause, so
~140s of response time over 141s of real time runs at ~99% of the GraphQL
allowance continuously. That resolves the contradiction charting found: the
primary budget read `5000/5000` while the driver was being throttled, because
the primary budget was never the constraint.

Consequences, in order of weight:

- **Reactive pacing instruments the wrong limit.** Watching
  `x-ratelimit-remaining` cannot see the wall that fires. Pacing must be
  conservative by construction — an enforced duty cycle — which is a design
  input to [What a work item is](./0029-queue-contract.md), not a tuning knob.
- **A GraphQL timeout is billed at the query's full declared cost plus a flat
  10 points.** Measured against a zero-drift control: declared cost 105 charged
  115, twice exactly; declared cost 2 charged 12. Zero bytes returned, full
  price billed. So halving a page on a 502 reduces both the odds and the cost of
  the next failure, linearly, to a floor of 11. The 502 carries no
  `x-ratelimit-*` headers at all, so the charge is invisible on the very
  response that levies it. Honest magnitudes: 43 such timeouts exhaust 5000 at
  cost 105, but prq's real `CENSUS_QUERY` page is cost 1, so ~454 — the
  mechanism is loaded and prq is not yet standing in front of it.
- **The ~10s 502 is not a rate limit and not a clock.** GitHub's own changelog
  separates resource limits from rate limiters: they cap what one query may
  consume. An identical query re-run after 60s failed identically, four times,
  clustered at 10.63–10.85s — while a declared-cost-3 query returned HTTP 200 at
  14.11s. So it belongs in the query-shape path and never in the backoff path,
  and `first:100 → first:25` returned 200 in 5.88s at cost 26. This corrects
  research note 0001b's "~10 second server-side execution budget": right rule of
  thumb, wrong mechanism.
- **Status code alone cannot classify a failure** — the fact
  [How a throttle is classified](./0030-throttle-classes.md) was blocked on. A
  502 timeout carries seven headers, no `x-ratelimit-*`, and 150 bytes of nginx
  HTML. A 401 carries no `x-ratelimit-*` either. A 403 rate limit carries the
  full set but **degenerate** — `limit 0, used 0, remaining 0` — served by
  Varnish with a REST-shaped JSON `{message}` body, not the HTML `post()`
  assumes. `retry-after` appeared on **none** of the seven live shapes. Four
  distinct failures arrive as HTTP 200 with `errors[]`.
  `x-github-request-id` is the only signal present on all seven, which makes it
  the thing worth persisting.
- **`errors[].type: RATE_LIMITED` is unverifiable without exhausting the
  token**, and the literal string appears nowhere in the docs or the published
  schema. Reported as undeterminable rather than asserted. Classify instead on
  the pair `status 200 && errors[] present && x-ratelimit-remaining === "0"`,
  which costs nothing and cannot be wrong. 403 and 429 are documented
  interchangeably for both limit kinds, so they must be handled identically and
  403 must never be read as "forbidden".
- **The cost formula is exact and client-side.** Verified 8/8, and it reproduces
  the map's measured census cost: `pullRequests(first:100)` is 1 connection plus
  100 nested `reviews(first:50)` = 101/100 → 1 point per page. So a retry budget
  can be denominated in points computed *before* sending.

Full findings, with the reproduction script:
[0023-github-limits-and-signals](../research/0023-github-limits-and-signals.md).
