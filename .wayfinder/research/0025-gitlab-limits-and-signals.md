# What GitLab's limits are, and how a throttle differs from a timeout

Answers ticket [0025](../tickets/0025-gitlab-limits-and-signals.md) for
[map-fetch](../map-fetch.md). Builds on [0019](0019-gitlab-mr-api.md) (fetch
semantics, complexity ceiling, authenticated header set) and
[0020](0020-gitlab-review-model.md) (the `gitlab-org/gitlab` timeout). Facts
already established there are cited, not re-derived.

**Provenance.** All `[LIVE]` measurements were taken **2026-08-26, 09:06–09:17
UTC**, against `gitlab.com` — `https://gitlab.com/api/graphql` (POST) and
`https://gitlab.com/api/v4/...` (GET) — with `curl`, endpoint named per finding.

**All live measurements are UNAUTHENTICATED, and that was not a choice.** The
driver's `glab` credential is dead: `glab auth status` fails with
`oauth2: "invalid_grant"`, and the keyring access token returns `401` on
`GET /api/v4/user`. `~/.config/glab-cli/config.yml` records
`oauth2_expiry_date: "2026-08-21T14:51:14+02:00"` — **the credential died
2026-08-21 12:51 UTC**, which also dates the window in which any GitLab-side
"throttle" the driver saw was in fact a 401. See
[§4 A dead credential is not a throttle](#4-a-dead-credential-is-not-a-throttle-and-costs-the-wrong-budget).
Every number that requires authentication is either cited from 0019 (measured
2026-08-19 while the token lived) or proven from GitLab's own source, and every
remaining hole is listed in [Open gaps](#open-gaps) with the exact command that
closes it.

Where a claim is about behaviour rather than a number, it is proven from the code
that owns it — `gitlab-org/gitlab` at `master` — because that is a primary source
and it does not require a live token.

## Summary

- **The documented per-user ceiling is 2,000 API requests per minute**, and 0019
  measured exactly that header live while authenticated (`ratelimit-limit: 2000`,
  `ratelimit-name: throttle_authenticated_api`, REST and GraphQL sharing one
  bucket). At ~55 requests per census, the census uses **2.75%** of one minute's
  allowance. The request budget is not the wall and cannot become one.
- **The 250-complexity ceiling is per request, statically, and nothing else.**
  Proven from source (`GitlabSchema.max_query_complexity` is evaluated per query
  in `multiplex`) and proven live: two consecutive queries scoring **181 each**
  inside the same rate-limit window (`ratelimit-reset: 1787735820`, observed
  16 → 17) both returned `200`. 362 points in one minute, no rejection. **There is
  no cumulative complexity budget.**
- **The ceiling is a function of authentication, not of plan.** Source constants:
  `DEFAULT_MAX_COMPLEXITY = 200` (unauthenticated), `AUTHENTICATED_MAX_COMPLEXITY
  = 250`, `ADMIN_MAX_COMPLEXITY = 300`. `max_query_complexity` reads only
  `current_user` and `current_user.admin`. **Tier-gating does not apply here** —
  unlike `changeRequesters`, which is genuinely paid-only, so the `REQUESTED_CHANGES`
  surprise cannot repeat for limits.
- **0019 is wrong on one point, and this changes the design.** GitLab *does*
  expose a cost figure on a **successful** response:
  `{ queryComplexity { limit score } }` returns
  `{"limit":200,"score":3}` [LIVE]. It is GitLab's `rateLimit { cost }`. Selecting
  it costs 3 of your own budget and is returned pre-execution, on success and on
  every non-rejected response. **GitLab pacing has a feedback signal after all.**
- **A throttle is unambiguously distinguishable from all three known failure
  modes, on HTTP status alone.** 429 for a throttle; 200 for a complexity
  rejection *and* for a timeout; 401 for a dead token. The two 200s are then split
  by whether the response has a `data` key at all. No overlap. Full table in
  [§6](#6-the-decisive-table).
- **The 429 body is `text/plain`, not JSON.** Source: `Rack::Attack`'s throttled
  responder returns `[429, {'Content-Type' => 'text/plain'}, ["Retry later\n"]]`.
  `src/gitlab.ts` calls `JSON.parse` on the body — a real throttle would surface
  as `GitLab returned 429` today (it throws on `!response.ok` first), but any
  future code that parses before branching on status will report a **JSON parse
  error for a throttle**.
- **A GitLab throttle is cheap to survive: `Retry-After` is at most one window.**
  Source: `retry_after = period - (now % period)` — a fixed, epoch-aligned window.
  For every throttle that matters here the period is 60s, so **the maximum
  correct wait is 60 seconds**, not GitHub's up-to-an-hour.
- **A new fourth failure mode, measured live: `HTTP 503` +
  `{"errors":[{"message":"Upstream Gitaly has been exhausted: maximum queue size
  reached. Try again later"}]}`.** Proven **transient**: the byte-identical query
  succeeded 8 seconds later. This one *should* be retried, and it is the only
  GitLab failure so far that should.
- **REST conditional requests work; a 304 is *not* free.** `If-None-Match`
  returns `304` with a 0-byte body [LIVE] — but `ratelimit-observed` increments
  exactly as for a 200, and `x-runtime` is unchanged (`1.045s` → `0.988s` on a
  100,102-byte page). **A GitLab 304 buys bandwidth, not budget and not server
  time** — the opposite of GitHub's answer in [0024](../tickets/0024-conditional-requests.md).
  `If-Modified-Since` is ignored outright.
- **GraphQL emits an `ETag` and ignores `If-None-Match`** [LIVE] — so the map's
  "GraphQL is a POST, there is no ETag" is half wrong in letter and entirely
  right in effect.

## Findings

### 1. The documented limits, and the page that owns each number

Source: **"Rate limits on GitLab.com"**,
<https://docs.gitlab.com/user/gitlab_com/#rate-limits-on-gitlabcom>. Verbatim
rows relevant to prq:

| Rate limit | Setting |
| --- | --- |
| Authenticated API traffic for a user | **2,000 requests each minute** |
| Unauthenticated traffic from an IP address | **500 requests each minute** |
| All traffic from an IP address | **2,000 requests each minute** |
| Authenticated non-API HTTP traffic for a user | 1,000 requests each minute |
| Advanced, project, or group search API for an IP address | 10 requests each minute |
| Protected paths for an IP address | 10 requests each minute |
| API requests from a user to `/api/v4/users/:id` | 300 requests every 10 minutes |
| Raw endpoint traffic for a project, commit, or file path | 300 requests each minute |
| Note creation on issues and merge requests | 60 requests each minute |

Same page, verbatim: *"When a request is rate limited, GitLab responds with a 429
status code. […] Rate limiting responses for the Projects, Groups, and Users APIs
do not include informational headers."*

Two secondary ceilings from that page matter to the map:

- **`All traffic from an IP address` = 2,000/min** is a *second* ceiling on the
  same traffic, scoped to the IP rather than the user. It is the mechanism behind
  the map's open question *"whether the queue should defend against traffic prq
  does not own"*: `gh`, `glab` and every coding agent on this machine share it.
- **Puma request timeout on GitLab.com is 60 seconds**
  (<https://docs.gitlab.com/user/gitlab_com/#puma>), and the **GraphQL request
  timeout is 30 seconds** (<https://docs.gitlab.com/api/graphql/#limits>). The
  GraphQL timeout binds first, which is why the `gitlab-org/gitlab` failure in
  0020 arrived as a GraphQL error document and not as an HTML 502.

**GraphQL-specific limits**, from <https://docs.gitlab.com/api/graphql/#limits>,
cross-checked against the constants in
<https://gitlab.com/gitlab-org/gitlab/-/blob/master/app/graphql/gitlab_schema.rb>:

| Limit | Value | Source of truth |
| --- | --- | --- |
| Max query complexity | **200 unauthenticated / 250 authenticated / 300 admin** | `DEFAULT_MAX_COMPLEXITY` / `AUTHENTICATED_MAX_COMPLEXITY` / `ADMIN_MAX_COMPLEXITY` |
| Max query depth | 15 unauthenticated / 20 authenticated | `DEFAULT_MAX_DEPTH` / `AUTHENTICATED_MAX_DEPTH` |
| Max page size | 100 nodes | `default_max_page_size 100` |
| Max query size | 10,000 characters | docs only |
| Request timeout | 30 seconds | `use Gitlab::Graphql::Timeout, max_seconds: Gitlab.config.gitlab.graphql_timeout` |
| Static validation | at most 5 errors, 0.5s budget | `validate_max_errors 5` / `validate_timeout 0.5.seconds` |
| Rate limits | *"For GitLab.com, see GitLab.com-specific rate limits"* | — i.e. **there is no GraphQL points budget at all** |

The last row is the structural difference from GitHub. GitHub meters GraphQL in
**points per hour**; GitLab meters it in **HTTP requests per minute**, in the same
bucket as REST, and caps the *shape* of each request instead of its cumulative
cost. 0019 measured the shared bucket directly (identical `ratelimit-name` across
REST and GraphQL, counter incrementing across both).

**Consequence: on GitLab a failed request is never more expensive than a
successful one.** The complexity rejection below consumed exactly one request —
the same as a full 100-node page. There is no GitLab analogue of a timeout tax.

### 2. Complexity is per request, and it is queryable on success

`queryComplexity` is a real field on `Query`. Live, unauthenticated
[POST `/api/graphql`, 2026-08-26]:

```
{ queryComplexity { limit score } }
-> 200  {"data":{"queryComplexity":{"limit":200,"score":3}}}
```

Scores measured on real selections, all unauthenticated against public projects:

| Query | `score` | Result |
| --- | --- | --- |
| `queryComplexity` alone | 3 | 200 |
| 0019 §4 rich selection, `projects(fullPaths:["gitlab-org/cli"])`, `first: 20` | **181** | 200, 10.2s first call |
| same, scalar fields only, `first: 20` | 63 | 200 |
| `iid` + `participants` + `commenters` + `approvedBy`, `first: 100` | 119 | 200, 9.1s |
| 0019 §4 rich selection, `first: 40` | **209** | **rejected** |

Notes that matter:

- **The score is self-inclusive**: asking for it costs 3 points. Cheap, and worth
  it — it is the only way to know a page size is safe *without* being rejected.
- **It is returned on success**, pre-execution, alongside `data`. That is exactly
  the shape of GitHub's `rateLimit { cost }` and it is what makes adaptive page
  sizing possible on GitLab. **This corrects 0019**, which states *"GitLab
  exposes no `rateLimit { cost }` node — there is no GitHub-style per-query cost
  readout, only the complexity number in the error when you exceed it."* The
  error is not the only readout.
- Docs confirm the field is intended for this:
  <https://docs.gitlab.com/api/graphql/#maximum-query-complexity> — *"You can
  query the complexity score of a query and the limit for the request."*

**Per request, not per minute.** Two consecutive rich queries (score 181 each),
same window:

```
call 1  status=200  score=181  ratelimit-observed: 16  ratelimit-reset: 1787735820
call 2  status=200  score=181  ratelimit-observed: 17  ratelimit-reset: 1787735820
```

362 complexity accepted inside one 60-second window against a limit of 200. The
ceiling is evaluated on the query document, once, before execution — `x-runtime`
on the rejection below is **34ms**, i.e. nothing ran. Combined with 0019's
finding that complexity is independent of `fullPaths` length, the complete rule
is: **complexity is a static property of the document, checked once, and page
size is the only lever.**

### 3. Which headers are actually on the wire

Documented set:
<https://docs.gitlab.com/administration/settings/user_and_ip_rate_limits/#response-headers>
— `RateLimit-Limit`, `RateLimit-Name`, `RateLimit-Observed`,
`RateLimit-Remaining`, `RateLimit-Reset` on *all* responses; plus
`RateLimit-ResetTime` and `Retry-After` on a 429. Same page, verbatim, and
load-bearing: *"Rate limits are enforced through two independent systems"* —
Rack::Attack limits appear in headers, **application-level limits do not**, and
*"Exceeding the issue creation limit results in a 429 response, even when previous
response headers indicated enough remaining authenticated API requests."*

**Measured, 2026-08-26, gitlab.com, unauthenticated.** Header names arrive
lowercase (HTTP/2). Every row is a real response:

| Status | Endpoint | `ratelimit-name` | `ratelimit-limit` | Other rate headers |
| --- | --- | --- | --- | --- |
| `200` | POST `/api/graphql` | `throttle_unauthenticated_api` | `500` | observed / remaining / reset |
| `200` (complexity rejection) | POST `/api/graphql` | `throttle_unauthenticated_api` | `500` | observed / remaining / reset |
| `200` | GET `/api/v4/projects/:id/merge_requests` | `throttle_unauthenticated_api` | `500` | observed / remaining / reset, plus `x-total`, `x-total-pages` |
| `304` | GET `/api/v4/projects/:id/merge_requests` | `throttle_unauthenticated_api` | `500` | observed / remaining / reset, plus `x-total` |
| `401` | GET `/api/v4/user` | `throttle_unauthenticated_api` | `500` | observed / remaining / reset |
| `401` | POST `/api/graphql` | `throttle_unauthenticated_api` | `500` | observed / remaining / reset |
| `503` (Gitaly) | POST `/api/graphql` | `throttle_unauthenticated_api` | `500` | observed / remaining / reset |
| `429` | **not measured** — see [Open gaps](#open-gaps) | — | — | — |

Verbatim, the 401 on `GET https://gitlab.com/api/v4/user`
(`date: Wed, 26 Aug 2026 09:06:57 GMT`, `x-request-id: a311aef1880b197e-SOF`):

```
HTTP/2 401
ratelimit-limit: 500
ratelimit-name: throttle_unauthenticated_api
ratelimit-observed: 13
ratelimit-remaining: 487
ratelimit-reset: 1787735220
```

Three shipped-vs-documented notes:

- **`RateLimit-Name` is present on every single response**, including 401, 304 and
  a complexity rejection. It is the cheapest possible way to know *which* bucket
  you are in, and it is the header that catches the demotion in §4.
- **`Retry-After` never appears outside a 429.** Not on 401, not on 503, not on
  200.
- **`RateLimit-Limit` is normalised, not literal.** Source:
  `rounded_limit = (limit * 1.minute / period).ceil`
  (<https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/gitlab/rack_attack/request_throttle_data.rb>).
  A 300-per-10-minutes throttle reports `RateLimit-Limit: 30`. **You cannot infer
  the window from the header** — use `RateLimit-Reset` / `Retry-After`.
- The window is a **fixed epoch-aligned bucket**, not a sliding one:
  `reset_time = now + (period - now % period)`. `ratelimit-observed` was seen
  dropping back to `1` mid-session as the window rolled. A pacing loop must
  therefore expect `remaining` to jump *up* discontinuously, and must not treat a
  low `remaining` as durable.

### 4. A dead credential is not a throttle, and costs the wrong budget

This is the sharpest result on the ticket, and it was found by accident: the
driver's own token is currently dead.

```
$ glab auth status
x gitlab.com: API call failed: oauth2: "invalid_grant" "The provided authorization
  grant is invalid, expired, revoked, does not match the redirection URI used in the
  authorization request, or was issued to another client."
```

`~/.config/glab-cli/config.yml` → `oauth2_expiry_date: "2026-08-21T14:51:14+02:00"`.
The access token is still in the keyring and still gets sent; both the REST and
the GraphQL path reject it. On the path prq actually uses:

```
POST https://gitlab.com/api/graphql
Authorization: Bearer <keyring token>

HTTP/2 401
content-type: application/json; charset=utf-8
ratelimit-limit: 500
ratelimit-name: throttle_unauthenticated_api
ratelimit-observed: 14
ratelimit-remaining: 486

{"errors":[{"message":"Invalid token"}]}
```

A syntactically invalid token (`Bearer glpat-0000…`) returns a byte-identical
response, so **an expired token and a garbage token are the same class** — as
they should be.

Three things follow, and each one settles a design question:

1. **`ratelimit-name` flips to `throttle_unauthenticated_api`, `limit` to 500.**
   A rejected request is not metered against the user's 2,000/min; it is metered
   against **500/min per IP**, shared with `gh`, `glab`, every browser tab and
   every coding agent on this machine. **A retry loop on a dead credential spends
   a budget that does not belong to prq**, and it spends it four times faster than
   the authenticated one. This is evidence for making
   *expired-or-revoked credential* a **terminal class that never retries** in
   [0030](../tickets/0030-throttle-classes.md) — not an assertion about tidiness.
2. **The 401 carries a GraphQL error envelope at a non-200 status.**
   `{"errors":[{"message":"Invalid token"}]}` — so a client that branches on
   `response.ok` before looking at the body (which `src/gitlab.ts:386` does)
   discards a perfectly good, human-meaningful reason and reports
   `GitLab returned 401`.
3. **It dates the driver's own throttling window.** The credential died
   **2026-08-21 12:51 UTC**. The map records the last census as
   `2026-08-20T13:15Z` with `census_run.failed` NULL for all 20 projects. Any
   GitLab-side failure the driver has seen *since* 2026-08-21 12:51 was a 401,
   not a throttle. The unexplained throttling on the map is a GitHub-side
   question.

One adjacent hazard, documented rather than measured:
<https://docs.gitlab.com/rate_limits/abuse_bans/> — *"GitLab returns HTTP status
code 403 for 1 hour, if 30 failed authentication requests were received in a
3-minute period from a single IP address"*, and *"No response headers are
provided."* It applies to **Git and container-registry requests only**, and is
disabled by default, so API 401s do not accumulate toward it. But it means
**403 must be treated as a long, headerless, IP-wide block** and never as
something to retry quickly.

### 5. What a throttle looks like, from the code that emits it

A live 429 was **deliberately not forced** — see [Open gaps](#open-gaps). The
shape is instead taken from the source that owns it, which is exact.

<https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/gitlab/rack_attack.rb>:

```ruby
rack_attack.throttled_responder = ->(request) do
  throttled_headers = Gitlab::RackAttack::RequestThrottleData.from_rack_attack(
    request.env['rack.attack.matched'], request.env['rack.attack.match_data']
  )&.throttled_response_headers
  [429, { 'Content-Type' => 'text/plain' }.merge(throttled_headers || {}),
   [Gitlab::Throttle.rate_limiting_response_text]]
end
```

<https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/gitlab/throttle.rb>:

```ruby
DEFAULT_RATE_LIMITING_RESPONSE_TEXT = 'Retry later'
def self.rate_limiting_response_text
  (settings.rate_limiting_response_text.presence || DEFAULT_RATE_LIMITING_RESPONSE_TEXT) + "\n"
end
```

<https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/gitlab/rack_attack/request_throttle_data.rb>:

```ruby
def throttled_response_headers
  common_response_headers.merge(
    { 'Retry-After' => retry_after.to_s, 'RateLimit-ResetTime' => reset_time.httpdate }
  )
end

def retry_after
  period - (now % period)
end
```

So a Rack::Attack throttle is: **`429`, `Content-Type: text/plain`, body
`"Retry later\n"`, the five `RateLimit-*` headers, plus `Retry-After` and
`RateLimit-ResetTime`.** `Retry-After` is the remainder of the current
epoch-aligned window, so it is **bounded by `period`** — 60 seconds for every
throttle prq can hit. Backing off correctly is cheap.

Two shapes, not one. The application-level limiter is a different code path:
<https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/api/helpers/rate_limiter.rb>
calls `too_many_requests!({ error: … }, retry_after: interval_value)`, and
<https://gitlab.com/gitlab-org/gitlab/-/blob/master/lib/api/helpers.rb#L677>:

```ruby
def too_many_requests!(message = nil, retry_after: 1.minute)
  header['Retry-After'] = retry_after.to_i if retry_after
  render_api_error!(message || '429 Too Many Requests', 429)
end
```

That yields **`429`, `application/json`,
`{"message":{"error":"This endpoint has been requested too many times. Try again
later."}}`, `Retry-After` present, and `RateLimit-*` describing some *other*,
un-exhausted throttle** — which is precisely the trap the docs warn about. Both
shapes are handled by the same rule as long as the classifier keys on the
**status code**, reads `Retry-After` if present, and **never assumes the 429 body
is JSON**.

The header contract is stable across GitLab's in-flight migration to
`Gitlab::Middleware::LabkitRackRateLimit`; the source comment states the labkit
path produces headers *"byte-identical to the legacy Rack::Attack 429"*.

### 6. The decisive table

Every "signal" column below is either measured live on 2026-08-26 or proven from
`gitlab-org/gitlab@master`. Classify on **HTTP status first**, then on presence
of the `data` key, then on the message.

| Failure mode | HTTP | Body | Decisive signal | Queue action |
| --- | --- | --- | --- | --- |
| **Rack::Attack throttle** | `429` | `text/plain`: `Retry later\n` | status `429` + `Retry-After` + `ratelimit-name` naming the exhausted throttle | **Back off** `Retry-After` seconds (≤60), then resume from the checkpoint |
| **Application-level limit** | `429` | JSON `{"message":{"error":"This endpoint has been requested too many times. Try again later."}}` | status `429`, `Retry-After` present, `ratelimit-remaining` still healthy | **Back off** `Retry-After`; do **not** trust `ratelimit-remaining` |
| **Complexity rejection** | **`200`** | `{"errors":[{"message":"Query has complexity of 209, which exceeds max complexity of 200"}]}` — **no `data` key at all**, `x-runtime` 34ms | 200 + `errors` + **`data` absent** + message matches `/^Query has complexity of \d+, which exceeds max complexity of \d+$/` | **Refuse.** Halve the page size and re-enqueue. Waiting fixes nothing — the limit is static |
| **Server-side query timeout** | **`200`** | `errors[]` of `Timeout on <Type>.<field>`, **`data` present and partial** (0020: 51 entries on `gitlab-org/gitlab`) | 200 + `errors` + **`data` present** + `x-runtime` ≈ 30s | **Refuse.** Keep the partial `data`, shrink page/selection, re-enqueue. Waiting fixes nothing |
| **Gitaly exhaustion** | `503` | `{"errors":[{"message":"Upstream Gitaly has been exhausted: maximum queue size reached. Try again later"}]}` | status `503`, `data: null`, `x-runtime` 5.4s | **Retry** with short backoff. Proven transient: identical query returned `200` 8s later |
| **Expired / invalid token** | `401` | GraphQL `{"errors":[{"message":"Invalid token"}]}`; REST `{"message":"401 Unauthorized"}` | status `401` **and** `ratelimit-name` flipped to `throttle_unauthenticated_api` | **Terminal.** Never retry. Stop the drainer and surface "run `glab auth login`". Retrying burns the 500/min IP bucket |
| **Failed-auth / abuse ban** | `403` | none documented | status `403`, **no** rate headers | **Terminal for ≥1h.** Git/registry paths only; never fast-retry a 403 |
| **Unreachable / hidden project** | `200` | `data` present, `project: null`, **no `errors`** | 200, no `errors`, null node | **Refuse per project**, keep walking the others (already handled at `src/gitlab.ts:695`) |

**There is no overlap, and no case needs the body parsed to reach the right
decision.** The one genuine near-miss — complexity rejection versus timeout, both
`HTTP 200` with `errors[]` — is separated by a single boolean: **the timeout has
partial `data`, the rejection has no `data` key whatsoever.** A secondary
confirmation is available for free in `x-runtime`: 0.03s versus ~30s. And a
tertiary one from `validate_max_errors 5`: a *validation* failure can carry at
most 5 errors, so the 51-error response in 0020 could not have been one.

What `src/gitlab.ts` does with these today, read-only for contrast:

- `if (!response.ok) throw new GitLabError('GitLab returned ${response.status}')`
  (line 386) collapses **429, 401, 403 and 503 into one string**, discarding
  `Retry-After`, `ratelimit-name` and the `Invalid token` message.
- `if (parsed.errors?.length)` (line 398) collapses **complexity rejection and
  timeout** into `GitLab reported N error(s): …`, and **throws away the timeout's
  partial `data`**, which is the one thing worth keeping.

### 7. Conditional requests: REST yes, free no

Measured [LIVE, 2026-08-26], `GET /api/v4/projects/gitlab-org%2Fcli/merge_requests?state=opened&per_page=1`:

```
call 1  (no conditional)      200   5456 bytes   etag: W/"136ece9965bab7452fd1b582b93f6b2c"   ratelimit-observed: 1   x-runtime 0.193
call 2  If-None-Match: <etag> 304      0 bytes   etag: same                                  ratelimit-observed: 2   x-runtime 0.204
call 3  If-Modified-Since: <future>
                              200   5456 bytes                                               ratelimit-observed: 3   x-runtime 0.296
```

And on a census-shaped page,
`?state=all&order_by=updated_at&per_page=20` on the same project (3,385 MRs):

```
call 1  200   100,102 bytes   x-runtime 1.045   x-total: 3385   etag W/"5acc2d3f20a012e8756ed4413504b2f0"
call 2  304         0 bytes   x-runtime 0.988   x-total: 3385   (same etag echoed)
call 3  304         0 bytes   x-runtime 0.351   x-total: 3385
```

Findings:

- **`If-None-Match` works and returns a true `304` with an empty body** — on a
  collection endpoint and on a single resource (`GET /projects/:id` → `200` then
  `304`). ETags are **weak** (`W/"…"`) and stable across repeated identical
  requests.
- **The 304 is not free of the request budget.** `ratelimit-observed` incremented
  on every 304 without exception (`1 → 2 → 3` on the first series;
  monotonically increasing on the second). This is the direct opposite of
  GitHub's rule, where a 304 is exempt from the primary rate limit.
- **The 304 is not free of server time either.** 1.045s → 0.988s. The body is
  computed, then discarded — Grape emits the ETag from the rendered
  representation. Only the ~100 KB transfer is saved.
- **`If-Modified-Since` is ignored.** No `Last-Modified` is emitted and a future
  `If-Modified-Since` still returns the full 200. `ETag` is the only validator.
- **A 304 is not information-free**: `x-total` and `x-total-pages` still arrive,
  so "has this collection changed, and how big is it" costs 0 bytes of body.
- **GraphQL emits an `ETag` and ignores it.** POST `/api/graphql` returns
  `etag: W/"66d0a189dbcd36227c5fbfbaaa3a0d94"` and
  `cache-control: max-age=0, private, must-revalidate`; replaying the identical
  POST with `If-None-Match` set to that value returns **`200` with the full
  body** and increments `ratelimit-observed`. So the map's *"GraphQL is a POST;
  there is no ETag"* is wrong about the header and right about the outcome — and
  now it is right for a measured reason rather than an assumed one.

### 8. The timeout would not reproduce today, and that is a finding

0019 and 0020 recorded `gitlab-org/gitlab` timing out as `HTTP 200` with 51
`errors[]` entries and partial data. Five attempts on 2026-08-26 against the same
project produced **no timeout**:

| Query | Result |
| --- | --- |
| 0019 §4 rich selection, `first: 20`, `gitlab-org/gitlab` (2,990 open MRs) | `503` Gitaly exhausted, 5.7s |
| identical query, 8 seconds later | **`200`, clean, 6.0s, complexity 181** |
| `iid` + `participants` + `commenters` + `approvedBy`, `first: 100` | `200`, clean, 9.1s |
| `iid` + `stack{…}` + `diffStatsSummary{…}`, `first: 100` | `200`, clean, 6.6s, 0 null stacks |
| unfiltered global `mergeRequests(state:opened, first:20)` — the query 0019 recorded as *"Request timed out"* | `200`, clean, **0.6s** |

The mechanism explains why. `GitlabSchema` uses graphql-ruby's
`GraphQL::Schema::Timeout`
(<https://github.com/rmosolgo/graphql-ruby/blob/master/lib/graphql/schema/timeout.rb>),
whose own documentation states: *"After the time has passed, any remaining fields
will be `nil`, with errors added to the `errors` key. Any already-resolved fields
will be in the `data` key."* Each aborted field contributes one
`TimeoutError`, whose message is `"Timeout on #{field.path}"`. GitLab's subclass
(`lib/gitlab/graphql/timeout.rb`) only logs; it does not change the response.

So **the timeout is a wall-clock race against server load, not a property of the
query.** 51 errors means 51 fields were still unresolved when the 30s deadline
passed. The design consequences are exact:

- A classifier must **never** infer "this project is too big" from project size.
  The same query is a 200 and a timeout on different days.
- Any retry of a timed-out page is a **coin flip**, so it must be bounded and
  paired with a smaller page — retrying the identical page is what turns one
  30-second failure into several.
- Conversely, the 503 Gitaly case *is* worth an immediate retry, and the evidence
  for that is the 8-second gap above.

### 9. Tier-gating does not reach the limits

The ticket asks because `REQUESTED_CHANGES` turned out to be paid-only. Checked
from source rather than guessed:

- `GitlabSchema.max_query_complexity(ctx)` branches on `current_user&.admin` and
  `current_user` only. No plan, no namespace, no licence check.
- `Gitlab::RackAttack.throttle_definitions` discriminates on `req.ip` or
  `req.throttled_identifer([...])` — identity and path, never plan.
- The GitLab.com limits table is published as one table with a single
  GitLab.com column; there is no per-tier column.

**So `kesh-back` / `kesh-front` on Free get the same 2,000/min bucket, the same
250 complexity ceiling and the same 30s GraphQL timeout as any paid project.**
Field *availability* is tier-gated (`changeRequesters`); limits are not. The
`REQUESTED_CHANGES` class of surprise cannot recur here.

## What this means for the queue design

1. **Pace GitLab by requests, never by points.** GitLab has no cumulative
   complexity or points budget — proven live (362 complexity in one window,
   accepted). The only cumulative quantity is **HTTP requests per minute**:
   2,000 authenticated per user, and a second 2,000/min ceiling per IP shared
   with the driver's other tools. One shared counter per provider is enough;
   GitLab needs no points arithmetic.
2. **The GitLab budget is not a constraint the census can reach.** ~55 requests
   per census against 2,000/min is 2.75% of one minute. The queue's GitLab
   pacing exists to be a good citizen and to keep the IP-wide bucket intact, not
   to avoid a wall. **Design the GitLab throttle path for correctness of
   classification, not for throughput.**
3. **Classify on HTTP status, and only then on shape.** `429` → back off;
   `503` → retry; `401`/`403` → terminal; `200` + `errors` → refuse, then split
   on the presence of `data` to decide whether partial results are salvageable.
   This is the whole classifier; it needs no message parsing to reach the right
   action, and message regexes should only ever refine a decision already made.
4. **Read the response before deciding.** The current `!response.ok` early throw
   is the single change that unlocks everything above: `Retry-After`,
   `ratelimit-name`, `ratelimit-remaining`, and the `Invalid token` message all
   arrive on responses the code currently discards unread. `ratelimit-name` in
   particular is present on **every** response and is the only reliable way to
   notice the unauthenticated demotion.
5. **Never `JSON.parse` a 429.** It is `text/plain` `"Retry later\n"`. Status
   must be inspected first, always.
6. **GitLab backoff is bounded by one minute.** `Retry-After = period - (now %
   period)` with a 60-second period. A GitLab throttle needs a short sleep and a
   checkpoint resume, not the hour-scale scheduling GitHub's reset implies. The
   two providers should share the *queue* but not a single backoff constant.
7. **Expired credential is a terminal class with a dedicated message.** It must
   never be retried and never be counted as a throttle: retrying spends the
   500/min IP bucket that `gh` and every agent in this repo share. The queue
   should stop the provider's drain entirely and surface `run glab auth login` —
   which is, today, exactly what the driver needs to be told.
8. **Adaptive page sizing is available on GitLab, cheaply.** Select
   `queryComplexity { limit score }` on every census page for 3 points. It
   reports the *authenticated* limit (250) and the actual score, so the walker can
   grow or shrink `first:` from a measured margin instead of a hard-coded 50, and
   it will notice immediately if it is ever running unauthenticated (limit 200 is
   the tell, before the 401 even matters).
9. **The complexity ceiling and the timeout are both "refuse and reshape", not
   "wait".** They differ only in what to keep: the timeout hands back usable
   partial data that the current code throws away. Given
   `writeCensus`'s full-replace semantics (`src/store.ts:899`), partial data must
   go to a checkpoint, never to `writeCensus`.
10. **Conditional requests cannot make the GitLab census cheaper in budget terms
    — only in bytes.** A 304 costs one request and roughly full server time. If
    an incremental census is built on REST `updated_after` paging, ETags are worth
    having for the ~100 KB per page they save, but they buy **no** headroom
    against the 2,000/min limit and must not be counted on to. GraphQL gets
    nothing at all. The real saving must come from **asking for fewer pages**, and
    the only lever for that is a watermark.

## Open gaps

Each gap names the exact command that closes it. Every one of them needs a live
GitLab login — `glab auth login` — which could not be run from this session.

- **A live 429 was never observed. Deliberately.** The reachable routes were all
  unacceptable: the search API (10/min per IP) returns `401` unauthenticated, so
  it needs the driver's token; `protected paths` (10/min per IP) means spamming
  OAuth/session endpoints, which is authentication abuse; the generic buckets need
  500 or 2,000 requests, which is sustained hammering of a shared IP. The 429
  shape in [§5](#5-what-a-throttle-looks-like-from-the-code-that-emits-it) is
  therefore **source-proven, not wire-proven**. To close it, accepting a
  one-minute search lockout for the authenticated user:
  ```
  for i in $(seq 1 12); do
    curl -sS -o /dev/null -D - -H "Authorization: Bearer $(glab auth status --show-token 2>&1 | grep -o '[0-9a-f]\{64\}')" \
      'https://gitlab.com/api/v4/search?scope=projects&search=kesh&per_page=1' \
      | grep -iE '^(HTTP|ratelimit|retry-after|content-type)'
  done
  ```
  Expect `200` ×10 then `429`. Record `content-type`, the body bytes, and whether
  `RateLimit-ResetTime` really ships.
- **The authenticated header set was not re-measured today.** The `2000` /
  `throttle_authenticated_api` values are cited from 0019 (2026-08-19). To
  refresh:
  `glab api --method GET -i "projects/albanian-technology-distribution%2Fkesh%2Fkesh-back/merge_requests?state=opened&per_page=1"`
  and confirm `ratelimit-limit: 2000` and `ratelimit-name: throttle_authenticated_api`.
- **The authenticated complexity limit (250) was not re-confirmed live.** It is
  proven from the source constant and was measured in 0019. To reconfirm in one
  request: `{ queryComplexity { limit score } }` with a live token — expect
  `"limit":250`.
- **`kesh-back` / `kesh-front` were not measured at all**, since both are private.
  Everything in this file is from public projects. The tier analysis in
  [§9](#9-tier-gating-does-not-reach-the-limits) says this should not matter, but
  it is reasoning from source, not measurement. To close, run the two commands
  above against both project paths and diff the header sets against
  `gitlab-org/cli`.
- **Whether a 304 is free of the *authenticated* bucket** was measured only on
  `throttle_unauthenticated_api`. The counter is the same Rack::Attack mechanism
  for both, so the result should hold, but to prove it:
  ```
  glab api --method GET -i "projects/gitlab-org%2Fcli/merge_requests?per_page=1"   # capture etag, ratelimit-observed
  curl -sS -D - -H "Authorization: Bearer <token>" -H 'If-None-Match: <etag>' \
    'https://gitlab.com/api/v4/projects/gitlab-org%2Fcli/merge_requests?per_page=1' | grep -i ratelimit-observed
  ```
  Expect `304` with `ratelimit-observed` incremented.
- **The timeout's `errors[]` entries were never captured verbatim.** 0020 counted
  51; the message format `Timeout on <Type>.<field>` comes from graphql-ruby's
  source, not from a captured GitLab response. If a future run hits one, log the
  full `errors[]` array — the `path` values would tell the walker exactly which
  fields are too expensive, which is better information than a page-size guess.
- **GitLab.com may have customised `rate_limiting_response_text`.** The default is
  `"Retry later\n"`; `Gitlab::Throttle.rate_limiting_response_text` reads an
  instance setting first, and GitLab.com's value is not public. This is why the
  classifier must key on status and never on the 429 body text.
- **Self-managed GitLab is out of scope**, as in 0019. Every limit here is
  gitlab.com SaaS on 2026-08-26; complexity ceilings, throttle periods and the
  30s GraphQL timeout are all instance-configurable.
