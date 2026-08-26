# What GitHub's rate limits are, and which signal names them

Live verification run **2026-08-26**, 09:06–09:19Z, against `api.github.com` with the
driver's own `gh` token (`gh` 2.98.0, account **ermand**, an OAuth token —
`gho_`, client id `178c6fc778ccc68e1d6a`, scopes `repo, read:org, gist,
admin:public_key, delete:packages, write:packages`). Every request was a read.
Ticket: [0023](../tickets/0023-github-limits-and-signals.md).

The question the ticket asks is why the driver was throttled while the GraphQL
primary budget sat at `5000/5000`. **It is answered below, and the answer is the
one limit that has no counter anywhere:** the secondary CPU-time-per-real-time
rule, which prq's census sits at ~100% of for its entire 2m21s run, by
construction, with no way to observe it.

A second, unlooked-for result came out of the probes and is the sharpest number
in this file: **a GraphQL timeout is billed at the query's full declared cost
plus a flat 10-point surcharge**, measured, with a controlled zero-drift
baseline. See [The 115-point timeout](#the-115-point-timeout).

## Summary

- **The primary budget is not, and cannot be, the wall.** GraphQL is 5,000
  points/hour for a user token. prq's `CENSUS_QUERY` page costs **1** and its
  `SCAN_QUERY` page costs **2** (both measured). A whole census is ~55 points.
  Nothing prq does at its current shape can exhaust 5,000.
- **The wall is the secondary CPU-time rule, and it is invisible.** GitHub allows
  *"no more than 90 seconds of CPU time per 60 seconds of real time … no more
  than 60 seconds of this CPU time may be for the GraphQL API"*, and says to
  *"roughly estimate the CPU time by measuring the total response time"*. A
  sequential walk with no pause spends ~1 second of response time per second of
  real time — i.e. **~60s of GraphQL CPU per 60s of real time, exactly the
  documented ceiling, for the whole census**. There is no header, no endpoint and
  no field that reports this. GitHub states plainly: *"There is not a way to
  check the status of your secondary rate limit."*
- **A GraphQL timeout costs the query's declared cost + 10 points.** Measured:
  declared cost 105 → charged **115** (twice, against a 0-point control over the
  same window); declared cost 2 → charged **12**. Zero bytes returned, full price
  billed, plus 10. This is a GitHub-specific asymmetry — `GlLimits` measured that
  GitLab charges a flat 1 request whatever the outcome.
- **The ~10s execution budget is not a rate limit, and not a clock either.**
  GitHub's own changelog: these limits *"are different from rate limiters. They
  don't track how many requests you send or how quickly. Instead, they cap the
  execution resources a single query can consume."* Waiting is useless — the
  identical query re-run after 60s failed identically. Only a thinner query
  helps. Five 502s clustered at 10.63–10.85s, but a declared-cost-3 query
  returned HTTP 200 at **14.11s**, so the ~10.7s cluster is not a universal
  timeout.
- **The signal set is bimodal and `post()` reads the wrong half.** A 502 timeout
  carries **no `x-ratelimit-*` headers at all**. A 401 from an expired token
  carries **none either**. But a rate-limit 403 carries the full set — with a
  REST-shaped JSON `{message}` body, not the HTML `post()` assumes. And four
  distinct failures all arrive as **HTTP 200 with `errors[]`**, which `post()`
  currently collapses into one message.
- **`retry-after` was never observed on any of the seven live failure shapes**,
  including a genuine primary-limit-exceeded 403. It is documented as
  conditional (*"if the `retry-after` response header is present"*). A queue that
  waits for `retry-after` to tell it what to do will wait forever.
- **A `rateLimit`-only GraphQL query appears to be free.** Two consecutive probes
  11 seconds apart both reported `used=307`. Budget can be polled without
  spending budget, the same way REST's `GET /rate_limit` can.

## The complete limit set, 2026

### Primary — GraphQL

| Limit | Value | Source |
| --- | --- | --- |
| User token (PAT, or app acting for a user) | **5,000 points/hour** | [GraphQL rate limits — Primary rate limit](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#primary-rate-limit) |
| App/OAuth app owned by a GHEC org, acting for a member | 10,000 points/hour | ibid. |
| App installation, non-GHEC | 5,000/hour, +50 per repo above 20 repos, +50 per user above 20 users, **capped at 12,500** | ibid. |
| App installation on GHEC | 10,000 points/hour | ibid. |
| `GITHUB_TOKEN` in Actions | 1,000 points/hour per repository (15,000 for enterprise resources) | ibid. |
| Measured live for this token | `limit: 5000`, resource `graphql` | measured 2026-08-26 |

### Primary — REST

| Limit | Value | Source |
| --- | --- | --- |
| Unauthenticated (per IP) | **60 requests/hour** | [REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#primary-rate-limit-for-unauthenticated-users) |
| Authenticated user | **5,000 requests/hour** | [ibid.](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#primary-rate-limit-for-authenticated-users) |
| GHEC-owned app acting for a member | 15,000 requests/hour | ibid. |
| App installation | 5,000/hour (15,000 on GHEC), same +50 scaling, capped 12,500 | [ibid.](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#primary-rate-limit-for-github-app-installations) |
| Git LFS | 300 req/min unauthenticated, 3,000 req/min authenticated, separate bucket | [ibid.](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#primary-rate-limit-for-git-lfs-access) |

### Primary — `search`

| Limit | Value | Source |
| --- | --- | --- |
| REST search, authenticated, all endpoints except code search | **30 requests/minute** | [REST search — Rate limit](https://docs.github.com/en/rest/search/search#rate-limit) |
| REST `GET /search/code`, authenticated | **10 requests/minute** | ibid. |
| REST search, unauthenticated | 10 requests/minute | ibid. |
| Result ceiling | **1,000 results per search** | [ibid.](https://docs.github.com/en/rest/search/search#about-search) |
| Repository scope ceiling | up to **4,000 repositories** searched per query | [ibid.](https://docs.github.com/en/rest/search/search#search-scope-limits) |
| Query length | ≤256 chars, ≤5 `AND`/`OR`/`NOT` operators | [ibid.](https://docs.github.com/en/rest/search/search#limitations-on-query-length) |

**GraphQL `search` is not subject to the 30/min REST search bucket.** Measured:
after ~30 GraphQL calls including two `search(type: ISSUE, first: 100)` queries,
`GET /rate_limit` still reported `search: {limit: 30, used: 0}` and
`code_search: {limit: 10, used: 0}`, while `graphql.used` had moved to 798. Every
GraphQL response carried `x-ratelimit-resource: graphql`, including the two
search queries. So prq's `SCAN_QUERY` spends only GraphQL points. The REST
search ceiling is irrelevant to prq unless it ever leaves GraphQL — but the
**1,000-result ceiling** is not irrelevant, and is exactly the reason
`src/query.ts:63-78` says the census cannot be a search.

### Secondary — shared by REST and GraphQL

Both pages carry this list verbatim
([GraphQL](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#secondary-rate-limits),
[REST](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#about-secondary-rate-limits)):

| Rule | Quoted value |
| --- | --- |
| Concurrency | *"No more than **100 concurrent requests** are allowed. This limit is shared across the REST API and GraphQL API."* |
| Points per minute | *"No more than **900 points per minute** are allowed for REST API endpoints, and no more than **2,000 points per minute** are allowed for the GraphQL API endpoint."* |
| **CPU time** | *"No more than **90 seconds of CPU time per 60 seconds of real time** is allowed. No more than **60 seconds** of this CPU time may be for the GraphQL API. You can roughly estimate the CPU time by measuring the total response time for your API requests."* |
| Compute | *"Make too many requests that consume excessive compute resources in a short period of time."* (no number given) |
| Content creation | 80 content-generating requests/minute, 500/hour. Not applicable — prq never writes. |
| OAuth token requests | 2,000/hour. Not applicable. |
| Escape hatch | *"These secondary rate limits are subject to change without notice. You may also encounter a secondary rate limit for **undisclosed reasons**."* |

Secondary-limit *points* are a different currency from primary points:
*"GraphQL requests without mutations"* = **1 point**, *"Most REST API `GET`,
`HEAD`, and `OPTIONS` requests"* = **1 point**
([table](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#calculating-points-for-the-secondary-rate-limit)).
So the 2,000/min GraphQL ceiling is **2,000 requests per minute**, ~33/s. prq
will never see it: the census is ~55 requests in 141 seconds.

**Of the four secondary rules that could apply to prq, three are far away and one
is not.** Concurrency 100: prq is sequential. 2,000 points/min: prq does ~23/min.
The undisclosed compute rule: unknowable. The CPU-time rule: **prq sits on it**,
see [Why the primary budget was full](#why-the-primary-budget-was-full-while-the-driver-was-throttled).

### Query limits (validation, not rate)

From the [Node limit](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#node-limit)
section: `first`/`last` is mandatory on every connection, must be **1–100**, and
*"Individual calls cannot request more than **500,000** total nodes."* Confirmed
live — see failure shape 4 below, which quotes the limit back at you.

## How the point cost is computed, and what prq's queries cost

The documented method
([Predicting the point value of a query](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#predicting-the-point-value-of-a-query)):

> 1. Add up the number of requests needed to fulfill each unique connection in
>    the call. Assume every request will reach the `first` or `last` argument
>    limits.
> 2. Divide the number by **100** and round the result to the nearest whole
>    number… The minimum point value of a call to the GraphQL API is **1**.

In practice: for each connection, its request count is the **product of the
`first` arguments enclosing it**; sum those, divide by 100, round to nearest.
The docs call this a "rough" calculation. **It is not rough — it was exact in
8 out of 8 successful measurements**, including the round-to-nearest edge
(`101/100 = 1.01 → 1`, not 2).

The schema
([`RateLimit`](https://docs.github.com/public/fpt/schema.docs.graphql), lines
48472–48505) exposes exactly six fields — `cost`, `limit`, `nodeCount`,
`remaining`, `resetAt`, `used`. There is **no `resource` field**; selecting one
is a validation error (shape 5 below). Note the wording of `nodeCount`: *"The
maximum number of nodes this query **may** return"* — declared, not delivered.
That wording is the whole billing model in one sentence.

### prq's two real queries, measured 2026-08-26

| Query | Connection arithmetic | Predicted | **Measured `cost`** | `nodeCount` | Wall |
| --- | --- | --- | --- | --- | --- |
| `CENSUS_QUERY`, `first: 100`, `REVIEW_PAGE = 50` (`src/query.ts:79`) | 1 `pullRequests` + 100 `reviews` = 101 | 1 | **1** | 5,100 | **7.22s** (page 1), **9.32s** (page 2) |
| `SCAN_QUERY`, `first: 100`, 20 repos (`src/query.ts:27`) | 1 `search` + 100 `latestOpinionatedReviews` + 100 `commits` = 201 | 2 | **2** | 10,200 | 3.81s / 4.30s |

Census measured against **`nebulaltd/pok-auctions`** (`totalCount: 333` all-state
pull requests) with a throwaway copy of `CENSUS_QUERY` whose `rateLimit`
selection was widened to `{ cost remaining limit used nodeCount resetAt }`.
`src/query.ts` was not modified. Scan measured against the 20 most recently
updated `nebulaltd` repositories, both `SCAN_FILTERS` halves
(`review-requested:@me` → 23 results, `involves:@me` → 41).

**Two corrections to the map fall out of this.**

1. The map records *"The sync is 2 GraphQL requests per provider at cost 1
   each"*. Measured cost is **2** per request at `PAGE_SIZE = 100`
   (`src/github.ts:43`), so a sync is **4 points per provider, not 2**. The
   `latestOpinionatedReviews(first: 100)` and `commits(last: 1)` connections in
   `PR_FIELDS` contribute 100 each; only `commits` being `last: 1` keeps it from
   being worse. Small in absolute terms, but the map's number is the one being
   reasoned from.
2. The map records the census page as *"100 nodes with their reviews nested cost
   **1** rate-limit point per page and returned in about 7s"* (`src/query.ts:70`).
   The cost is confirmed. **The 7s is the load-bearing half and it is worse than
   recorded**: page 2 of the largest repo took **9.32s**, which is 93% of the
   documented 10-second timeout window. The census's biggest page is one field
   away from the 502 path — and a 502 now costs 11 points instead of 1.

### The cost formula, verified

Every row measured 2026-08-26. "Connections" is the sum of enclosing-`first`
products; `N` is the outer `pullRequests(first: N)`.

| Probe | Connections | Predicted | **Measured** | `nodeCount` | Wall | Result |
| --- | --- | --- | --- | --- | --- | --- |
| `rateLimit` only | 0 | 1 (floor) | 1 reported, **0 charged** | 0 | 0.4s | 200 |
| `CENSUS_QUERY` @100 | 101 | 1 | **1** | 5,100 | 7.22s | 200 |
| `SCAN_QUERY` @100 | 201 | 2 | **2** | 10,200 | 3.81s | 200 |
| `pullRequests` + `timelineItems` @100 | 1+100 = 101 | 1 (101/100 = 1.01) | **1** | 10,100 | 5.49s | 200 |
| + heavy scalar fragments | 101 | 1 | **1** | 10,100 | 7.62s | 200 |
| + `files` + `commits` @100 | 301 | 3 | **3** | 30,100 | **14.11s** | **200** |
| `HEAVIER` @25 (6 conns/PR + nested) | 1+105×25 = 2,626 | 26 | **26** | 62,525 | 5.88s | 200 |
| two aliased `HEAVIER` @25 | 2×2,626 = 5,252 | 53 | **53** | 125,050 | 4.18s | 200 |
| `HEAVIER` @30 + `reactions` | 1+205×30 = 6,151 | 62 | **62** | 78,030 | 8.27s | 200 |
| same, inner `comments` 20→100 | 6,151 | 62 | **62** | 318,030 | 5.55s | 200 |
| `HEAVIER` @100 | 1+105×100 = 10,501 | **105** | *never returned* | ~250,100 | 10.63–10.85s | **502** ×4 |
| `golang/go` PRs + reviews + timeline @100 | 201 | **2** | *never returned* | — | 10.69s | **502** |

Two things to read off this table. First, `nodeCount` is not the trigger for
failure: 318,030 declared nodes returned HTTP 200 in 5.55s, while ~250,100
declared nodes 502'd. Second, **wall clock is not the trigger either**: a
declared-cost-3 query ran **14.11s and returned HTTP 200**, while a
declared-cost-2 query on a huge cold repo 502'd at 10.69s.

## The 115-point timeout

This is the sharpest measurement in the file, so here is the arithmetic in full.

`used` was read with a `rateLimit`-only query immediately before and immediately
after each event. A **control** was run first over the same 11-second window with
no timeout in it, to subtract concurrent traffic from sibling agents sharing this
token.

```
control:    used=307  →  [sleep 11s]                        →  used=307   Δ = 0
treatment:  used=192  →  [HEAVIER @100, 502 in 10.628s]      →  used=307   Δ = 115
treatment:  used=307  →  [HEAVIER @100, 502 in 10.670s]      →  used=422   Δ = 115
treatment:  used=786  →  [golang/go cheap, 502 in 10.688s]   →  used=798   Δ = 12
```

`HEAVIER` @100 has a **declared cost of 105** (10,501 connections). It was
charged **115**, twice, to the point, with a zero-drift control. The `golang/go`
probe has a **declared cost of 2** and was charged **12**.

> **charge on timeout = the query's full declared cost + a flat 10 points**

Three things this rules out, which is the point of measuring instead of
inferring:

- **Not a flat fee.** 115 and 12 are not the same number.
- **Not proportional to work done.** Both queries returned zero bytes. The
  105-point query was billed as if it had delivered all 250,100 declared nodes,
  and then charged 10 more for the privilege of failing.
- **Not free, and not visible.** The 502 response carries **no `x-ratelimit-*`
  headers**. You cannot learn you were charged 115 points from the response that
  charged you. It takes a second, separate request to find out.

GitHub documents the surcharge's existence but not its size:

> *"If a timeout occurs for any of your API requests, additional points will be
> deducted from your primary rate limit for the next hour to protect the speed
> and reliability of the API."*
> — [GraphQL rate limits, Timeouts](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#timeouts)

The phrase *"for the next hour"* reads as though it could mean an ongoing tax.
Measured, it is a **one-time charge at the moment of failure**: the control
window immediately following a timeout showed 0 drift over 11 seconds. A
full-hour observation was not made, so an hour-long residual effect is not
excluded — but nothing was observable for 11 seconds afterwards.

### What it costs prq, honestly

Two numbers, because only one of them is about prq:

- **A synthetic cost-105 query**: 5000 / 115 ≈ **43 timeouts exhaust the hourly
  GraphQL budget**. A retry-the-same-query loop on a query that shape converts
  one slow query into total primary-budget exhaustion inside a couple of minutes.
- **prq's actual `CENSUS_QUERY` page** (declared cost 1): a timeout costs
  **11 points**, so 5000 / 11 ≈ **454 page-timeouts** to exhaust the budget. All
  55 pages of a census timing out costs 605 points — a bad afternoon, not a
  lockout.

The honest reading: at prq's *current* query shape the surcharge cannot exhaust
the primary budget. It becomes a live danger the moment the queue does either of
the things it will be tempted to do — **enrich the census selection** (cost rises
linearly with the nested `first` products) or **blind-retry a 502**. The
mechanism is loaded; prq just isn't standing in front of it yet.

**This inverts the assumption ticket
[0009](../tickets/0009-refresh-and-caching.md) was written under.** 0009 reasons
that two queries at cost 1 each make a retry nearly free, which argues for
retrying rather than degrading. That is **true for the scan** (cost 2, worst case
12 on a timeout, and a scan is 2 requests) and **false for any enriched census
page**, and the difference is the *weight of the query*, not the retry policy. A
retry budget has to be denominated in points, not attempts.

For contrast, from `GlLimits` on ticket 0025: **GitLab charges its throttle
bucket a flat 1 request per HTTP request regardless of outcome** — a complexity
rejection (HTTP 200, `errors[]`, `x-runtime: 34ms`) costs exactly what a full
100-node page costs. So a failed GitLab query is never more expensive than a
successful one. The declared-cost-plus-10 tax is a GitHub-specific asymmetry, and
the one queue serving both providers cannot use one retry-cost model for both.

## Which signals a response actually carries

Seven shapes, all captured live on 2026-08-26 unless marked. This is the table
[0030](../tickets/0030-throttle-classes.md) is blocked on.

| # | Failure | Status | `x-ratelimit-*` | `retry-after` | `x-github-request-id` | Body | `server` | Does waiting help? |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Success (baseline) | 200 | **all 5**, `resource: graphql` | no | yes | JSON `data` | `github.com` | n/a |
| 2 | Expired / invalid token | **401** | **none** | no | yes | REST JSON `{message: "Bad credentials", status: "401"}` | `github.com` | **No — never** |
| 3 | Primary limit exceeded (unauth IP bucket) | **403** | **all 5**, degenerate: `limit: 0`, `remaining: 0`, `used: 0`, `reset` in future | **no** | yes | REST JSON `{message: "API rate limit exceeded for <ip>…"}` | **`Varnish`** | **Yes — until `x-ratelimit-reset`** |
| 4 | Node limit exceeded | 200 | all 5 | no | yes | `{errors: [{type: "MAX_NODE_LIMIT_EXCEEDED", …}]}`, **no `data` key** | `github.com` | **No — query shape only** |
| 5 | Query validation error | 200 | all 5 | no | yes | `{errors: [{extensions: {code: "undefinedField"}, …}]}`, **no `type`**, no `data` | `github.com` | **No — bug in the client** |
| 6 | **Execution timeout** | **502** | **none** | no | yes | **HTML**, 150 bytes, nginx | `github.com` | **No — thinner query only** |
| 7 | Resource limit / partial failure *(0001b, not re-forced today)* | 200 | all 5 | no | yes | partial `data` **plus** `errors[]` | `github.com` | **No — thinner query only** |
| 8 | Primary limit exceeded, authenticated *(documented, not forced)* | **200** | all 5, `remaining: 0` | no | yes | `errors[]`, message names the limit | — | **Yes — until `x-ratelimit-reset`** |
| 9 | Secondary limit *(documented, not forced)* | **200 or 403** (REST: **403 or 429**) | present, `remaining` may be **non-zero** | **maybe** | yes | error message naming a secondary limit | — | **Yes — `retry-after`, else ≥60s, then exponential** |

The five `x-ratelimit-*` headers, per the
[docs table](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#checking-the-status-of-your-primary-rate-limit),
are `x-ratelimit-limit` / `-remaining` / `-used` / `-reset` (UTC epoch seconds) /
`-resource` (*"For GraphQL requests, this will always be `graphql`"*, confirmed
live on all 30+ calls including `search`).

### The verbatim captures

Rows 2, 3, 4 and 6 are the ones `post()` gets wrong, so here they are exactly.

**Row 2 — 401, expired or invalid token.** The complete header set was
`server`, `date`, `content-type`, `x-github-request-id`,
`x-github-media-type: github.v3; format=json`, `x-github-edge-region`,
`connection: close`, plus CORS/CSP boilerplate. **No `x-ratelimit-*`.**

```json
{
  "message": "Bad credentials",
  "documentation_url": "https://docs.github.com/rest",
  "status": "401"
}
```

**Row 3 — 403, a real primary-limit-exceeded response.** Forced safely by sending
*no* `Authorization` header at all, so the 60/hour unauthenticated IP bucket
answered instead of the driver's token. Nothing was spent.

```
HTTP/2 403
server: Varnish
content-type: application/json; charset=utf-8
x-ratelimit-limit: 0
x-ratelimit-remaining: 0
x-ratelimit-used: 0
x-ratelimit-reset: 1787738958
x-ratelimit-resource: graphql
x-github-request-id: C720:2F530E:7F758C:7B842C:6A8EAD3E
x-github-media-type: github.v3; format=json
```
```json
{"message":"API rate limit exceeded for 188.164.222.2. (But here's the good news: Authenticated requests get a higher rate limit. Check out the documentation for more details.)","documentation_url":"https://docs.github.com/rest/overview/resources-in-the-rest-api#rate-limiting"}
```

Four things worth naming. It is served by **Varnish**, not `github.com` — this is
an edge rejection that never reached GraphQL, which is why the body is
REST-shaped rather than a GraphQL `errors[]` document. `x-ratelimit-limit: 0` and
`used: 0` are **degenerate** — a classifier can key on `remaining === 0`, but it
cannot compute a budget from `limit`. There is **no `retry-after`**, on a
response that is unambiguously a rate limit. And `x-ratelimit-resource` says
`graphql` even though the response never entered GraphQL.

**Row 4 — HTTP 200 carrying only `errors[]`, with a `type`.**

```json
{"errors":[{"type":"MAX_NODE_LIMIT_EXCEEDED","locations":[{"line":1,"column":123}],"message":"By the time this query traverses to the reactions connection, it is requesting up to 1,000,000 possible nodes which exceeds the maximum limit of 500,000."}]}
```

**Row 5 — HTTP 200, `errors[]`, but no `type` field at all.** Validation errors
use `extensions.code` instead, so a classifier that switches on `errors[0].type`
sees `undefined` here:

```json
{"errors":[{"path":["query Scan","rateLimit","resource"],"extensions":{"code":"undefinedField","typeName":"RateLimit","fieldName":"resource"},"locations":[{"line":3,"column":51}],"message":"Field 'resource' doesn't exist on type 'RateLimit'"}]}
```

**Row 6 — the 502.** Reproduced five times, 10.63–10.85s. The response is 150
bytes of nginx HTML and its **entire** header set is below. Seven headers, and
not one of them is about rate limiting:

```
HTTP/2 502
content-length: 150
content-type: text/html
date: Wed, 26 Aug 2026 09:10:25 GMT
server: github.com
vary: Accept-Encoding, Accept, X-Requested-With
x-github-edge-region: fra
x-github-request-id: 3F9C:28335B:8279FC:7E7E11:6A8EAD68
```
```html
<html>
<head><title>502 Bad Gateway</title></head>
<body>
<center><h1>502 Bad Gateway</h1></center>
<hr><center>nginx</center>
</body>
</html>
```

### On `errors[].type: RATE_LIMITED`

**Yes for the mechanism, unverified for the exact string.** A GraphQL throttle
does arrive as HTTP 200:

> *"If you exceed your primary rate limit, the response status will still be
> `200`, but you will receive an error message, and the value of the
> `x-ratelimit-remaining` header will be `0`."*
>
> *"If you exceed a secondary rate limit, the response status will be `200` or
> `403`, and you will receive an error message that indicates that you hit a
> secondary rate limit."*
> — [Exceeding the rate limit](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#exceeding-the-rate-limit)

The `errors[].type` **mechanism** is confirmed live: row 4 returned
`"type": "MAX_NODE_LIMIT_EXCEEDED"` in exactly that position. The specific token
`RATE_LIMITED` does **not** appear anywhere in GitHub's own rate-limit
documentation or in the published schema — GitHub does not enumerate GraphQL
error types as documentation. **I could not verify it live** without deliberately
exhausting the driver's budget, which the ticket forbids. Treat the string as
probable but unconfirmed, and classify on the pair
(`status === 200` ∧ `errors[]` present ∧ `x-ratelimit-remaining === "0"`) rather
than on the literal, which costs nothing and cannot be wrong.

On 403 versus 429: GitHub documents **both**, interchangeably, for **both**
primary and secondary limits — *"you will receive a `403 Forbidden` or
`429 Too Many Requests` response"*
([REST troubleshooting](https://docs.github.com/en/rest/using-the-rest-api/troubleshooting-the-rest-api#rate-limit-errors)).
Only 403 was observed. **A classifier must treat 403 and 429 identically**, and
must not read 403 as "forbidden" — the live 403 above was a rate limit with a
perfectly valid request.

## Which limits are invisible before they fire

This is the answer that constrains the design, so it is stated flatly.

| Limit | Observable in advance? | Evidence |
| --- | --- | --- |
| GraphQL primary points | **Yes** | `x-ratelimit-remaining` on every 200; `rateLimit { remaining }`; `GET /rate_limit` |
| REST core / search / code_search points | **Yes** | same headers; `GET /rate_limit` buckets |
| Node limit (500,000) | **Yes** — computable client-side | it is a pure function of the query text |
| Point cost of a query | **Yes** — computable client-side, exactly | formula verified 8/8 |
| **CPU time, 90s/60s (60s GraphQL)** | **No** | no header, no field, no endpoint |
| **Concurrency ceiling, 100** | **No** | no counter |
| **Points/minute, 900 REST / 2,000 GraphQL** | **No** | no counter |
| **Execution resource limits** | **No** | GitHub withholds the specifics by design |
| **The timeout surcharge** | **No** | the 502 carries no `x-ratelimit-*` at all |
| **"Undisclosed reasons"** | **No** | documented as existing and unspecified |

GitHub says it once, plainly, and it is the sentence the queue has to be designed
around:

> *"There is not a way to check the status of your secondary rate limit."*
> — [Checking the status of your rate limit](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#checking-the-status-of-your-rate-limit)

And on the execution limits, from GitHub's own changelog:

> *"While we can't share all specifics to preserve the integrity of our
> platform, note that these limits are different from rate limiters. They don't
> track how many requests you send or how quickly. Instead, they cap the
> execution resources a single query can consume."*
> — [GraphQL API resource limits](https://github.blog/changelog/2025-09-01-graphql-api-resource-limits/), 2025-09-01

**Consequence, stated as the ticket asks.** Every limit prq can *see* is one it
cannot realistically hit. Every limit that can realistically stop prq is one it
cannot see. Reactive pacing — watch `remaining`, slow down when it drops — is
therefore not a strategy but a category error: it instruments the wrong limit.
**Pacing must be conservative by construction**, derived from a client-side model
of a budget nobody reports, and validated only by the *absence* of throttling
over time. The single exception is the sequence *throttled → back off →
`x-ratelimit-reset`*, which is reactive and observable, and which handles the one
class prq has never actually hit.

## Why the primary budget was full while the driver was throttled

The charted contradiction resolves cleanly, and the resolution is arithmetic on
numbers already in the map.

Measured while charting: a full census is **~55 pages in 2m21s (141s)** across 20
projects. `performCensus` (`src/engine.ts:240`) walks sequentially with no pause
between pages. Measured today: individual census pages take **7.22s** and
**9.32s** on the largest repo; the census average is 141/55 ≈ **2.56s**.

Sequential and un-paused means real time is *spent* on responses:

```
GraphQL "CPU" per 60s of real time  ≈  sum of response times / real time × 60
                                    ≈  ~140s / 141s × 60
                                    ≈  59.4 seconds
documented ceiling                  =  60 seconds
```

The census runs at **~99% of the GraphQL CPU-time allowance for its entire
duration**, and the documented estimator is response time, so this is GitHub's
own metric, not a proxy I invented:

> *"You can roughly estimate the CPU time by measuring the total response time
> for your API requests."*

Two aggravating factors push it over rather than merely up to the line. Server
CPU time may **exceed** response wall time whenever GitHub resolves nested
connections in parallel — and a census page is 100 `reviews` connections resolved
under one `pullRequests` connection, which is exactly the shape that would be
parallelised. And this token is shared: `gh` on the command line and coding
agents in this repo spend the same allowance (visible today — `graphql.used`
moved from 55 to 798 during this session with three sibling agents active).

That is the wall. It fits every fact charting recorded: the primary budget stayed
at 5000 because points were never the constraint; nothing was persisted in
`census_run.failed` because the map already establishes `writeCensus` returns
early on failure after overwriting the row (`src/store.ts:918`); and it fires
under sustained sequential load, which is precisely and only what the census is.

**It also settles the "raise the ceiling instead of respecting it" question the
map parks in Not-yet-specified.** A second token, or a GitHub App installation
token, buys more *points*. Points were never the constraint. The CPU-time rule is
per-user real-time throughput, so a second token buys nothing against the limit
that is actually binding — unless it is a genuinely different identity, which the
map rules out of scope anyway. **Pacing is the only lever.**

## Is the ~10s 502 a rate limit at all?

**No. It is a resource limit, and waiting cannot fix it.** Three independent
lines of evidence.

**GitHub says so.** The changelog quoted above states the resource limits *"are
different from rate limiters. They don't track how many requests you send or how
quickly."* The docs put timeouts under their own
[Timeouts](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#timeouts)
heading, separate from both primary and secondary limits: *"If GitHub takes more
than 10 seconds to process an API request, GitHub will terminate the request…
you may receive either a `502` or `504` status code."*

**Waiting was tested and does not help.** The identical query, re-run after a
60-second wait, failed identically (502 at 10.802s versus 10.628s). Four
consecutive attempts across ~2 minutes all failed at 10.63–10.85s.

**Thinning was tested and does help.** The same query with `first: 100 → 25` —
one argument changed, nothing else — returned **HTTP 200 in 5.88s at cost 26**.

So it belongs in the **query-shape path, not the backoff path**. A 502 means
"ask for less", never "ask later". A queue that puts it in the backoff path will
retry the same shape forever at 11 points minimum per attempt, and the *only*
thing that changes is the budget.

Two refinements that matter for classifying it, both of which correct the earlier
research note [0001b](./0001b-graphql-query-budget.md):

- **The ~10s is not a clean clock.** Five 502s clustered tightly at
  10.63–10.85s, which is a real termination boundary. But a declared-cost-3 query
  against the same repo ran **14.11s and returned HTTP 200**, and a
  declared-cost-62 query with 318,030 declared nodes returned in 5.55s. So
  elapsed time predicts the *boundary* once you are being terminated, but does
  not predict *whether* you will be. 0001b's *"the failure mode is a ~10 second
  server-side execution budget"* is a good rule of thumb and a wrong mechanism.
- **There are two failure shapes in this family, not one.** The timeout path
  returns **HTML 502/504** with no `x-ratelimit-*`. The resource-limit path
  returns *"partial results with errors"* — HTTP 200, partial `data` **plus**
  `errors[]` (changelog; observed in 0001b at cost 4). Same cause, opposite
  detection: one is a status code, the other is a 200 that looks like success.
  Both mean "ask for less".

## Reproducing this

Everything above was measured with `fetch` from a Bun script against
`https://api.github.com/graphql` with headers
`authorization: bearer $(gh auth token)`, `content-type: application/json`,
`user-agent: prq-research-0023`. The cheap checks reproduce directly:

```bash
# Live buckets, including search (30/min) and code_search (10/min).
# This endpoint does not count against the core limit.
gh api /rate_limit --jq '.resources'

# Every x-ratelimit-* header on an ordinary success.
gh api graphql -f query='query { viewer { login } }' --include 2>&1 | grep -i '^x-ratelimit\|^x-github-request-id'

# The cost and declared node count of any query — and this probe appears to be free.
gh api graphql -f query='query { rateLimit { cost used remaining limit resetAt nodeCount } }' --jq '.data.rateLimit'

# CENSUS_QUERY's real cost. Mirror src/query.ts:79 and widen only the rateLimit
# selection; do not edit src/query.ts.
gh api graphql -F owner=nebulaltd -F name=pok-auctions -F first=100 -f query='
query($owner: String!, $name: String!, $first: Int!) {
  rateLimit { cost remaining limit used nodeCount }
  repository(owner: $owner, name: $name) {
    pullRequests(first: $first, states: [OPEN, CLOSED, MERGED], orderBy: { field: UPDATED_AT, direction: DESC }) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes { number updatedAt reviews(first: 50) { nodes { state author { login } } } }
    }
  }
}' --jq '.data.rateLimit'   # => cost 1, nodeCount 5100

# Row 3, the live 403 rate-limit response. Costs the driver nothing: it answers
# from the unauthenticated 60/hour IP bucket, not the token.
curl -sS -D - -o /dev/null -X POST https://api.github.com/graphql \
  -H 'content-type: application/json' -H 'user-agent: prq-research-0023' \
  -d '{"query":"query { viewer { login } }"}'

# Row 4, MAX_NODE_LIMIT_EXCEEDED. Rejected at validation, so no server work.
gh api graphql -f query='query { repository(owner:"nebulaltd",name:"pok-auctions"){ pullRequests(first:100){ nodes { comments(first:100){ nodes { reactions(first:100){ nodes { content } } } } } } } }'
```

The timeout-surcharge measurement is the one to reproduce carefully, because it
**spends real points** and other agents may share the token. Read `used` with the
free `rateLimit` probe immediately before and after, and run a same-duration
control with no timeout in it to subtract concurrent traffic. The query that
reliably 502s at declared cost 2 — cheapest known reproduction, ~12 points:

```bash
gh api graphql -f query='
query { rateLimit { cost nodeCount used }
  repository(owner:"golang",name:"go"){
    pullRequests(first:100, states:[OPEN,CLOSED,MERGED], orderBy:{field:UPDATED_AT,direction:DESC}){
      totalCount
      nodes { number bodyText
        reviews(first:100){ nodes { state submittedAt bodyText author { login } } }
        timelineItems(first:100){ nodes { __typename ... on IssueComment { bodyText } ... on PullRequestReview { bodyText } } }
      }
    }
  }
}'
```

## What this means for the queue design

1. **Pace on a client-side model, not on `remaining`.** The only limit that binds
   is unreportable. The queue's primary control has to be a **duty cycle it
   enforces itself**: after a request returns, idle for a fraction of its own
   elapsed time before issuing the next. A 50% duty cycle (sleep as long as the
   request took) halves the census's ~99% CPU-time occupancy to ~50% and roughly
   doubles the wall time to ~5 minutes. That trade only stops being painful once
   the census is incremental — which is why **pacing and incrementality are one
   change, not two**. `remaining` is still worth recording, but as telemetry, not
   as a control input.

2. **A single drainer, and concurrency as a config knob defaulted to 1.** The
   binding limit is throughput per unit real time, so parallel workers multiply
   the exceedance directly: two workers at 100% each is 200% of the allowance.
   The documented guidance agrees — *"you should make requests serially instead of
   concurrently. To achieve this, you can implement a queue system for requests"*
   ([REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api#avoid-concurrent-requests)),
   which is a fair description of this ticket's destination. The 100-concurrency
   ceiling is a red herring; prq would be throttled on CPU time long before it.

3. **The classifier keys on four things, in this order.** Status code alone is
   insufficient — four distinct failures arrive as HTTP 200, and the only genuine
   rate-limit response captured live was a 403 whose body was REST-shaped JSON.
   Order matters because the cases overlap:
   1. `status ∈ {403, 429}` **or** (`status === 200` ∧ `errors[]` ∧
      `x-ratelimit-remaining === "0"`) → **throttled**. Wait until
      `x-ratelimit-reset`; honour `retry-after` if present; if `remaining` is
      non-zero it is a *secondary* limit — wait ≥60s and back off exponentially.
   2. `status === 401` → **credential failure**. Never retry. This is the shape
      that has already bitten the GitLab side mid-operation.
   3. `status ∈ {502, 504}` **or** `errors[]` alongside partial `data` →
      **too big**. Halve the page and re-enqueue. Never retry unchanged.
   4. `errors[]` with no `data` and no rate-limit signal → **client bug**
      (validation, node limit). Fail loudly; a retry cannot help. Note that
      validation errors carry `extensions.code` and **no `type`**, so switching
      on `errors[0].type` alone silently misses them.

4. **Read headers, and read them on failures too.** `post()`
   (`src/github.ts:95-140`) reads none. It must capture all five `x-ratelimit-*`
   plus `retry-after` plus `x-github-request-id` — and crucially, on the
   **non-2xx** path as well, which currently throws before looking at anything.
   Two traps live there: the 403 body is JSON with a `message`, not the HTML the
   comment at `src/github.ts:115` assumes, so it should be parsed and surfaced;
   and the 502 has no headers to read at all, so the code must tolerate their
   absence rather than treating missing headers as zero remaining.

5. **Persist `x-github-request-id` on every failure.** It is the *only* signal
   present on all seven live failure shapes, including the 401 and the 502 that
   carry nothing else. It is what makes a throttle report to GitHub possible, and
   the map already records that *"no throttle has ever been recorded"* — request
   ids in the queue's attempt log are how that stops being true.

6. **Denominate the retry budget in points, not attempts.** A timeout costs
   `declared_cost + 10`, and declared cost is **computable client-side before
   sending** — the formula was exact 8/8. So the queue can price every request
   before it issues it, and price its own failure. Concretely: cap the points a
   single job may burn on retries, and make degradation the response to hitting
   that cap. This is also the honest answer to 0009's retry-versus-degrade
   question, with the magnitudes attached rather than assumed.

7. **Shrinking the page on a 502 genuinely helps, twice over.** It reduces the
   *probability* of the next failure (`first: 100 → 25` turned a 502 into a
   5.88s success) **and** the *cost* of one if it happens, linearly in declared
   cost, down to a floor of 11 points for a cost-1 query. Halving the page is
   therefore strictly correct on a 502, with no tuning judgement required.

8. **Guard the census page size as a resource, and treat 9.32s as the alarm.**
   The largest repo's page already runs at 93% of the 10-second window at
   `PAGE_SIZE = 100` / `REVIEW_PAGE = 50`. Any enrichment of `CENSUS_QUERY` moves
   it over, and over means 11 points and zero rows instead of 1 point and 100
   rows. The queue should record elapsed time per request and treat a page
   crossing ~8s as a signal to reduce its own page size **before** it starts
   failing — the one genuinely predictive local signal available, since GitHub
   offers none.

9. **One retry-cost model per provider, not one for both.** GitHub taxes failure
   (declared cost + 10); GitLab does not (flat 1 request, whatever happens,
   per `GlLimits`). The shared queue can have one *policy* — classify, back off,
   degrade — but the cost function it prices attempts with has to be per-provider.

10. **A `rateLimit`-only GraphQL query appears to be free**, so the drainer can
    checkpoint the real budget without spending it. Worth confirming over a
    longer run before relying on it; measured here as a single control pair
    (`used` 307 → 307 across two probes 11s apart).

## Open gaps

- **The `+10` surcharge has two anchor points, not a curve.** Charges of 115 on
  declared cost 105 and 12 on declared cost 2 fit `cost + 10` exactly and rule
  out a flat fee. They do not distinguish `+10` from a small multiplicative term
  that happens to land on 10 at both ends. Three attempts to force a timeout at
  an intermediate declared cost all **succeeded** instead (5.5s, 8.3s, 14.1s) —
  which is itself the finding that the boundary is not a clock, but it left the
  curve under-sampled. Anyone re-testing should aim for a declared cost near 40.
- **`errors[].type: "RATE_LIMITED"` is unconfirmed.** The `type` mechanism is
  proven (`MAX_NODE_LIMIT_EXCEEDED` captured live) but the literal string is
  absent from GitHub's documentation and schema, and forcing it would require
  exhausting the driver's budget. Classify on `remaining === "0"`, not on the
  string.
- **No secondary-limit response was captured live**, by design — forcing one
  means sustained hammering, which the ticket forbids and which risks locking the
  driver out of unrelated work. Row 9 of the signal table is documented shape
  only. It is the single most valuable capture still missing, and the queue's own
  attempt log is the right instrument: **persist status, all headers and body on
  every failure**, and the first real throttle in normal operation will document
  itself.
- **The CPU-time occupancy figure is a derivation, not a direct reading.** ~99%
  comes from measured wall times over a measured census duration via GitHub's own
  response-time estimator. Actual server CPU is unobservable, and if nested
  connections are resolved in parallel the true figure is *higher*, not lower.
  The conclusion is robust to the error bar in the direction that matters; the
  precise number is not.
- **Whether the timeout surcharge really persists "for the next hour"** was
  observed for 11 seconds after a timeout (0 drift) and not for an hour. An
  hour-long residual tax is not excluded.
- **Whether the HTTP-200 partial-results resource-limit path also charges the
  surcharge** is untested. Only the 502 path was measured.
- **REST was measured only via `GET /rate_limit`.** prq is GraphQL-only today, so
  the REST core bucket was observed but no REST failure was forced. Related
  findings from `FreeRequests` on ticket
  [0024](../tickets/0024-conditional-requests.md), not independently verified
  here: a `304` from `if-none-match` costs **0** core points (`x-ratelimit-used`
  unchanged across a 200/304/200 triple), matching the documented promise that
  *"Making a conditional request does not count against your primary rate limit
  if a `304` response is returned"*; and `/repos/{owner}/{repo}/events` returns
  **`x-poll-interval: 60`**, a server-dictated pacing signal with no GraphQL
  analogue. If any part of the queue ever speaks REST, both change its cost
  model.
- **`x-ratelimit-limit: 0` on the live 403** means a client cannot derive a
  budget from a throttle response, only a reset time. Whether an *authenticated*
  throttle reports a real `limit` is unverified.
