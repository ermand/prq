# Whether a request can be free

Ticket [0024](../tickets/0024-conditional-requests.md), the cache half of the
driver's "cache and queues" framing. Parent map:
[A fetch layer that cannot bombard a forge](../map-fetch.md).

Run 2026-08-26, 09:06–09:23Z. GitHub live against `gh` authenticated as
**ermand** and direct `curl` with `gh auth token`; every REST measurement reads
`x-ratelimit-used` / `x-ratelimit-remaining` out of the response itself rather
than trusting `/rate_limit`. GitLab live **unauthenticated** — the driver's
`glab` OAuth token is expired again (`invalid_grant`, `glab auth status`
[LIVE]), which is the third recorded instance of the failure the map already
notes. Numbers for "the driver's real projects" come from the 20 rows in
`census_run` in `.prq/state.db`, read read-only.

`[LIVE]` marks a claim measured here. `[DOC]` marks a claim owned by a cited
primary source. Claims with both were verified against the source *and*
reproduced.

Every GraphQL probe cost 1–2 points and no rate limit was tripped. `GhLimits`
(ticket 0023) was burning the same GraphQL budget in deliberate 115-point
chunks during this run; where a counter could have been confounded by that, the
measurement was redone back-to-back.

## Summary

- **A 304 is free on GitHub, and it is free by contract.** [DOC] *"Making a
  conditional request does not count against your primary rate limit if a `304`
  response is returned and the request was made while correctly authorized with
  an `Authorization` header."* [LIVE] Eight consecutive conditional GETs against
  `/repos/ermand/prq/pulls?state=all&per_page=100` returned 304 with
  `x-ratelimit-used` pinned at **76** and `remaining` pinned at **4924**; the
  next unconditional GET moved it to **77**.
- **A 304 is *not* free on GitLab.** [LIVE] Three consecutive 304s on
  `/projects/gitlab-org%2Fgitlab-svgs/merge_requests` advanced
  `ratelimit-observed` 1 → 2 → 3 and `ratelimit-remaining` 499 → 498 → 497. The
  free-probe trick is GitHub-only. GitLab's ETag is also weak (`W/"<md5>"`) where
  GitHub's is a strong content hash.
- **GitHub's ETag is a content hash, provably.** [LIVE] Three different URL
  spellings of the same query returned byte-identical ETags, and an empty `[]`
  body produced the **same** ETag `"d0bde640c7…"` on two different repos and two
  different endpoints. "Nothing here" has a globally constant ETag.
- **A REST census is 2215 requests against 34 GraphQL pages, and it is not worth
  it.** For the driver's real 20 projects: REST needs 34 list pages + 2181
  per-PR review calls = **2215 requests**; GraphQL needs **34 pages at 1 point
  each**. At the measured 0.913 s per review call that is **~27 min for the 18
  GitHub projects alone** against a measured 2m21s for the whole GraphQL census.
  REST would consume **33 % of the 5000/hr core budget per census** (3 censuses
  per hour) where GraphQL consumes **0.7 %** (147 per hour). There is no axis on
  which REST wins — it is not even cheaper in secondary points (1643 vs 27).
- **GraphQL has no conditional request at all, proven by exhaustion.** [LIVE]
  `POST /graphql` emits no `etag`, no `last-modified`, no `cache-control`;
  `If-None-Match` and `If-Modified-Since` are ignored and the point is charged.
  [DOC] *"Conditional requests for unsafe methods, such as `POST` … are not
  supported."* The schema carries exactly five directives — `@deprecated`,
  `@include`, `@oneOf`, `@skip`, `@specifiedBy` — and `Repository.pullRequests`
  takes no `since`, no `updatedAfter`, no `filterBy`. `GET /graphql` is not a
  query transport: it ignores the `query` parameter and returns the 7.9 MB
  introspection document.
- **A review does bump the pull request's `updated_at`** — undocumented, and
  measured on **1238 of 1241** pull requests carrying reviews across 20 repos.
  The three exceptions are bursts of `COMMENTED` reviews coalesced into one
  bump, leaving the trailing members **1 s, 1 s and 6 s** past `updated_at`.
  So a 304 on a `sort=updated` probe **is** a trustworthy "nothing moved"
  signal, with one named caveat: a watermark set to exactly `max(updated_at)`
  would permanently skip reviews inside that coalescing window. An overlap
  margin closes it; the measured requirement is 6 s.
- **The hybrid is viable, trustworthy, and still not worth building** — because
  the thing it saves is one point. [LIVE] A single `search(type: ISSUE, query:
  "…18 repos… is:pr updated:>=2026-08-20")` returned **all 81 pull requests that
  moved in 6 days with all 152 review acts, `hasNextPage: false`, at cost 1**.
  A conditional REST probe would cost 0 points instead of 1, in exchange for 18
  requests, 18 stored ETags, a second transport inside the queue, and a signal
  that still has to be followed by the GraphQL request anyway.
- **So "cache" collapses into "the store already is the cache".** Response
  bodies are worth nothing in storage: the only conditional-request win needs a
  32-byte ETag, not a body, and the transport the census actually uses cannot be
  revalidated at all. The whole cache half of the driver's ask is answered by
  [How a census becomes incremental](../tickets/0028-incremental-census.md), and
  the mechanism it needs is a watermark plus a merging write, not a cache.

**Verdict: not viable as a strategy, viable as a mechanism nobody needs.** The
REST census is refused on measured numbers. The REST+ETag probe works and is
trustworthy to within a 6-second coalescing window, and is refused on value: it
saves ≤34 points/hour out of 5000.

## Findings

### 1. A 304 costs no primary budget on GitHub

[DOC] [Best practices for using the REST API](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api?apiVersion=2022-11-28)
— *"Most endpoints return an `etag` header … Making a conditional request does
not count against your primary rate limit if a `304` response is returned and
the request was made while correctly authorized with an `Authorization` header.
This makes conditional requests especially useful when you poll an endpoint,
because each `304 Not Modified` response is fast and does not use your rate
limit."*

First live pair, `/repos/nebulaltd/oddsy-backend/pulls?state=all&per_page=100&sort=updated&direction=desc`,
back-to-back inside 5 s [LIVE]:

| # | Request | HTTP | `x-ratelimit-used` | `remaining` | Body |
| --- | --- | --- | --- | --- | --- |
| 1 | unconditional | 200 | 30 | 4970 | 2,020,638 B |
| 2 | `If-None-Match: "f7a8d0c9…"` | **304** | **30** | **4970** | 0 B |
| 3 | unconditional | 200 | 31 | 4969 | 2,020,638 B |

Because siblings share the token, the pair was redone as an 8× run on a quiet
repo, `/repos/ermand/prq/pulls?state=all&per_page=100` [LIVE]:

```
etag="d0bde640c72b435477db6edab6e59a0fd2d607dddd42dc24b51d2235ebb47e08"  used_after_200=76
304-probe1..8  HTTP=304  used=76  remaining=4924   (all eight identical)
final unconditional 200 -> used=77
```

Eight 304s, zero movement. The claim holds.

The 304 also carries the full rate-limit header set and
`cache-control: private, max-age=60, s-maxage=60` — see §5 for what that
`s-maxage` implies for polling frequency.

Same behaviour on the other endpoint a census would need,
`/repos/nebulaltd/oddsy-backend/pulls/300/reviews?per_page=100`: 200 `used=33`
→ 304 `used=33` → 200 `used=34` [LIVE]. And on
`/repos/nebulaltd/oddsy-backend/events?per_page=100`: 200 `used=36` → 304
`used=36` → 200 `used=37` [LIVE], which matches
[the events documentation](https://docs.github.com/en/rest/activity/events?apiVersion=2022-11-28)
[DOC]: *"Events are optimized for polling with the `ETag` header. If no new
events have been triggered, you will see a `304 Not Modified` response, and your
current rate limit will be untouched."*

#### The ETag is a strong content hash

Not a version tag, not a timestamp — a hash of the response body [LIVE]:

```
"d0bde640c72b435477db6edab6e59a0fd2d607dddd42dc24b51d2235ebb47e08"   <- /repos/ermand/prq/pulls?state=all&per_page=100
"d0bde640c72b435477db6edab6e59a0fd2d607dddd42dc24b51d2235ebb47e08"   <- /repos/ermand/prq/pulls?per_page=100&state=all
"d0bde640c72b435477db6edab6e59a0fd2d607dddd42dc24b51d2235ebb47e08"   <- /repos/ermand/prq/pulls?state=all&per_page=100&page=1
```

The same value came back later from a completely different repo and a
completely different endpoint —
`/repos/nebulaltd/oddsy-frontend/issues?state=all&since=<now>&per_page=1`, body
`[]`, 5 bytes [LIVE]. So `d0bde640…` is the ETag of the empty JSON array,
globally. Two consequences: parameter order and redundant `page=1` do not
fragment the cache, and a queue could dedupe identical responses across
projects by ETag alone.

#### GitLab counts its 304s

Measured unauthenticated on `gitlab-org/gitlab-svgs` (a quiet project, chosen
because `gitlab-org/gitlab` genuinely changes between two consecutive requests)
[LIVE]:

```
200  etag=W/"57d1fc2f1e52dd0631317078d55a2198"
304  observed=1  remaining=499
304  observed=2  remaining=498
304  observed=3  remaining=497
   ratelimit-limit: 500   ratelimit-name: throttle_unauthenticated_api
   cache-control: max-age=0, private, must-revalidate
```

`ratelimit-observed` advances on every 304. GitLab's throttle counts requests,
not bodies, and conditional requests buy bandwidth and server work but **no
budget**. GitLab's ETag is also weak (`W/` prefix, MD5-shaped) against GitHub's
strong SHA-256-shaped hash.

This is a genuine provider asymmetry and it matters for a queue that owns both:
a "free probe" tier can only ever be a GitHub optimisation.

### 2. Which REST endpoints could serve the census, and at what count

Two endpoints, both with ETag support, both documenting `304 Not Modified`:

| Endpoint | ETag | 304 | Measured body | Measured latency |
| --- | --- | --- | --- | --- |
| `GET /repos/{owner}/{repo}/pulls?state=all&per_page=100` | yes | yes [DOC][LIVE] | 1.96–2.02 MB / page | 3.19 s, 4.12 s, 5.94 s (pages 1–3) |
| `GET /repos/{owner}/{repo}/pulls/{n}/reviews?per_page=100` | yes | yes [LIVE] | ~3 KB typical | **0.913 s mean** over 12 serial calls |

[DOC] [List pull requests](https://docs.github.com/en/rest/pulls/pulls?apiVersion=2022-11-28#list-pull-requests)
takes `state`, `head`, `base`, `sort`, `direction`, `per_page`, `page` and
**nothing else** — there is no `since` on this endpoint, and documented
responses are `200`, `304`, `422`. Each row is a `Pull Request Simple`, which
does carry `updated_at`, `requested_reviewers`, `labels`, `draft` and full
nested `head.repo` / `base.repo` `Repository` objects. That last part is why a
page of 100 weighs 2 MB.

The asymmetry the ticket asks to state honestly: **reviews are per-PR on REST.**
GraphQL nests `reviews(first: 50)` inside the `pullRequests` connection and pays
for it in the *same* request; REST has no repo-wide reviews endpoint, so every
pull request costs its own round trip.

Request counts for the driver's actual 20 projects (`census_run`):

| Provider | Projects | PRs | Review acts | GraphQL pages / points | REST list pages | REST review calls | REST total |
| --- | --- | --- | --- | --- | --- | --- | --- |
| github | 18 | 1616 | 3233 | 27 | 27 | 1616 | **1643** |
| gitlab | 2 | 565 | 332 | 7 | 7 | 565 | **572** |
| **total** | **20** | **2181** | **3565** | **34** | **34** | **2181** | **2215** |

**65 REST requests for every 1 GraphQL page.**

The 34 pages are `Σ ceil(prs / 100)` at the `PAGE_SIZE = 100` in
`src/census.ts:115`, which both providers' census clients pass through. The
map's *"~55 pages"* is the figure for a whole run; the gap is accounted for —
the `project` table now holds **34** active projects, and the 14 that carry no
`census_run` row were all added `2026-08-20T14:29Z`, *after* the 13:15Z census
[LIVE, `.prq/state.db`]. Each of those still costs a minimum one-page walk. The
20-project figures above are the ones with measured row counts behind them.

### 3. Both sides of the trade, computed — and refused

The two limits are enforced on different units, so this has to be tabulated
rather than argued.

[DOC] [Rate limits for the REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api?apiVersion=2022-11-28):
primary REST limit is **5,000 requests/hour** for a user token. Secondary limits
are *"no more than 900 points per minute … for REST API endpoints, and no more
than 2,000 points per minute … for the GraphQL API endpoint"*, with *"Most REST
API `GET` … requests"* = **1 point** and *"GraphQL requests without mutations"*
= **1 point**. Plus *"no more than 100 concurrent requests"* and *"no more than
90 seconds of CPU time per 60 seconds of real time"*.

[DOC] [Rate limits and query limits for the GraphQL API](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api):
primary GraphQL limit is **5,000 points/hour**, where a query's points are
*"the number of requests needed to fulfill each unique connection … divided by
100 and rounded"*, minimum 1.

That formula reproduces the map's measured census cost exactly.
`CENSUS_QUERY` (`src/query.ts:79-94`) is one `pullRequests(first: 100)`
connection — 1 request — wrapping `reviews(first: 50)` — one request per pull
request, so 100. `101 / 100 → 1`. Measured `rateLimit.cost` on real census-shaped
pages: **1** [LIVE], and 34 pages therefore cost 34 points.

| | GraphQL census (today) | REST census (hypothetical) |
| --- | --- | --- |
| Requests | 34 | **2215** |
| Primary GraphQL points | 34 of 5000/hr (**0.7 %**) | 0 |
| Primary REST requests | 0 | **1643 of GitHub's 5000/hr (33 %)** + 572 against GitLab's own request throttle |
| Secondary points | 34 | **2215** |
| Censuses/hour before primary exhaustion | **147** | **3** (GitHub bucket) |
| Bytes down | ~34 modest pages | **~70 MB** of list pages alone (34 × ~2 MB) |
| Wall clock, serial | **2m21s** (measured, map) | **~27 min** GitHub only (1616 × 0.913 s + 27 × 4.4 s); ~36 min both providers |

The ticket asks whether REST might use "far fewer points". It does not use fewer
points on any axis. It uses **zero GraphQL points** and **2215 of a different
5000** — which is 65× worse in requests, 65× worse in secondary points, and
consumes a third of the core budget that `gh` on the command line and the coding
agents in this repo share with prq.

And the wall-clock number cannot be fixed by parallelising, which is exactly the
trap. [DOC] *"To avoid exceeding secondary rate limits, you should make requests
serially instead of concurrently."* Concurrency is also what the 90s-CPU-per-60s
rule punishes. A REST census is either ~30 minutes of serial traffic or a
deliberate walk into the class of throttle the driver has already been hit by.

**Not worth it.** Stated without hedging: a REST census is refused.

### 4. The hybrid probe — trustworthy, with one named caveat

The question that decides it: **is a 304 on a `sort=updated` list a trustworthy
"nothing moved" signal, including for a review landing on a pull request whose
other fields did not change?**

The list body carries `updated_at` per row and nothing review-shaped, so the
signal is exactly as good as the claim "a review bumps `updated_at`". That claim
is documented nowhere. It was measured.

Method: one GraphQL page per repo, `pullRequests(first: 100, states: [OPEN,
CLOSED, MERGED], orderBy: {field: UPDATED_AT, direction: DESC})` with
`reviews(last: 20) { state submittedAt }`, snapshot-consistent inside a single
response. Count pull requests where some review's `submittedAt` is strictly
later than the pull request's own `updatedAt` — i.e. review activity the
timestamp did not absorb. 20 repos: 14 large public OSS
(`cli/cli`, `rust-lang/rust`, `kubernetes/kubernetes`, `vercel/next.js`,
`golang/go`, `nodejs/node`, `oven-sh/bun`, `denoland/deno`, `facebook/react`,
`microsoft/TypeScript`, `grafana/grafana`, `elastic/elasticsearch`,
`pandas-dev/pandas`, `home-assistant/core`) and 6 of the driver's own
(`nebulaltd/oddsy-backend`, `pok-auctions`, `bond-backend`, `oddsy-frontend`,
`tokitoki`, `holiwise-chat-api`).

**1241 pull requests carrying reviews. 3 violations. 0.24 %.** [LIVE]

| Repo | `updated_at` | Trailing review | Lag |
| --- | --- | --- | --- |
| `nebulaltd/pok-auctions#240` | 2026-08-11T09:21:48Z | `COMMENTED` @ 09:21:49Z, 09:21:51Z | 1 s, 3 s |
| `grafana/grafana#131508` | 2026-08-25T21:15:15Z | `COMMENTED` @ 21:15:21Z | 6 s |
| `microsoft/TypeScript#63968` | 2026-08-24T19:13:23Z | `COMMENTED` @ 19:13:24Z | 1 s |

`pok-auctions#240` is the durable one, and it is worth reading closely. Re-read
live from REST 15 days after the fact [LIVE]:

```
updated_at = 2026-08-11T09:21:48Z    merged_at = 2026-08-11T09:09:58Z
reviews:  … 4904705606 dionverushi COMMENTED submitted=2026-08-11T09:21:48Z
             4904705791 dionverushi COMMENTED submitted=2026-08-11T09:21:49Z
             4904705982 dionverushi COMMENTED submitted=2026-08-11T09:21:51Z
```

Nothing happened on this pull request after 09:21:51 and `updated_at` is still
09:21:48. So:

- the review at `:48` **did** move `updated_at` — on an already-merged pull
  request, no less;
- the reviews at `:49` and `:51` did not.

Read together with the other two violations and the 1238 clean cases, the rule
is: **submitting a review bumps the pull request's `updated_at`, and a burst of
review submissions coalesces into a single bump.** The measured coalescing
window is **≤ 6 s**.

That is the named caveat, and it is narrow but real:

- **For a probe, the hole is harmless.** A 304 means "no `updated_at` moved",
  and every burst produces at least one bump. Follow the bump and you fetch the
  whole pull request, all reviews included. Nothing is lost.
- **For a watermark, the hole bites.** A `since` set to exactly
  `max(updated_at)` skips the trailing members of a burst *permanently*, because
  their own timestamps never enter the ordering. The fix is an overlap margin.
  Measured requirement: 6 s. Recommend 5 minutes — cheap, and it also covers the
  60 s edge-cache and the search-index lag in §6.

**False positives, measured, and they are the safe direction.** Polling
`/repos/rust-lang/rust/pulls?state=all&per_page=100&sort=updated&direction=desc`
every 40 s [LIVE]:

```
09:12:38 probe=1 HTTP=200 used=43 etag="15cd3e5871086  top=#160911 updated=2026-08-26T09:11:09Z
09:13:20 probe=2 HTTP=304 used=44 etag="15cd3e5871086
09:14:02 probe=3 HTTP=304 used=44 etag="15cd3e5871086
09:14:44 probe=4 HTTP=200 used=45 etag="36927f8f781c4  top=#160911 updated=2026-08-26T09:11:09Z
09:15:25 probe=5 HTTP=304 used=45 etag="36927f8f781c4
09:16:08 probe=6 HTTP=304 used=47 etag="36927f8f781c4
```

Cross-checked against GraphQL truth at 09:14:53: the newest `updatedAt` in the
whole repo was still 09:11:09Z, so probes 2 and 3 were correctly 304 — and
probe 4's fresh ETag reflects a body change with **no** `updated_at` movement at
all (100 rows carry `head.repo` counters, `labels`, `requested_reviewers`, all
of which flap on their own). The probe over-reports. Over-reporting costs one
wasted GraphQL page and never loses data. The `used=44` at probe 2 and `used=47`
at probe 6 are sibling agents on the shared token, which is why §1's
back-to-back 8× run is the load-bearing measurement and this one is not.

#### Probe candidates, measured

| Probe | 200 body | Sensitivity | Verdict |
| --- | --- | --- | --- |
| `/pulls?state=all&per_page=100&sort=updated&direction=desc` | 2.02 MB | complete | works, absurdly fat on a miss |
| `/pulls?state=all&per_page=1&sort=updated&direction=desc` | **24,208 B** (oddsy-backend), 21,819 B (pok-auctions) | complete — `sort=updated desc` puts *any* moved PR at position 1 | 84× cheaper, same signal |
| `/repos/{o}/{r}/events?per_page=100` | 579,974 B | carries `PullRequestReviewEvent` directly | fine probe, useless source — see below |
| **`/issues?state=all&sort=updated&direction=desc&since=T&per_page=1`** | **9,438 B**, or **5 B (`[]`)** when nothing moved | complete, and `since` makes it *answer* rather than signal | best of the four |

[DOC] The docs are explicit that `sort=updated` hurts cacheability — *"Some
parameters, such as `sort=updated`, reorder the list whenever an item changes …
pages that you already fetched can return new data instead of `304 Not
Modified`"* — but that warning is about **paging**. For a page-1-only probe the
reordering is precisely the mechanism that makes it complete: any pull request
that moves is guaranteed to surface at position 1.

The `/issues` route is the strongest and was not obvious. [DOC] The pulls
reference states *"Pull requests are a type of issue"*, and `/issues` accepts
`since` — *"Only show results that were last updated after the given time"*.
Live [LIVE]:

- `/repos/nebulaltd/oddsy-backend/issues?state=all&since=2026-08-20T13:13:27Z&per_page=100&sort=updated&direction=desc`
  returned 5 rows, **2 of them pull requests** (`#327`, `#252`), identifiable by
  the `pull_request` key.
- An `/issues` row has 33 keys and `repository_url` is a **string** — there is no
  nested `Repository` object, so none of the repo-level counters that make the
  `/pulls` probe flap are present. A much stabler ETag.
- With `since=<now>` the body is literally `[]`, 5 bytes, carrying the universal
  empty-array ETag.
- 200 `used=72` → 304 `used=72` → 200 `used=73`.

`/repos/{o}/{r}/events` deserves a note because it looks tailor-made and is not.
It is the one endpoint GitHub documents for polling, it emits
`X-Poll-Interval: 60` [LIVE], and it carries review activity directly — of 100
events on `oddsy-backend`, **36 `PullRequestReviewEvent`** (with
`payload.review.state`, e.g. `approved`) and **41
`PullRequestReviewCommentEvent`** [LIVE]. But [DOC] *"The timeline will include
up to 300 events. Only events created within the past 30 days will be
included"*, and the `Link` header confirms `rel="last"` = page 3 [LIVE]; those
300 events covered only **2026-08-14 → 2026-08-23**, nine days, for one
mid-activity repo. [DOC] also warns *"event latency can be anywhere from 30s to
6h"*. Usable as a probe, unusable as a census source.

### 5. What GraphQL offers instead of a 304 — nothing, proven by exhaustion

Recorded the way the other map recorded `involves:@me` having no GitLab
equivalent.

**No conditional request on the transport** [LIVE]. Response headers of
`POST https://api.github.com/graphql` contain **no** `etag`, **no**
`last-modified`, **no** `cache-control` — only `vary` and the rate-limit set.
Sending both conditionals anyway:

```
POST /graphql  -H 'If-None-Match: "deadbeef"'  -H 'If-Modified-Since: Wed, 26 Aug 2026 00:00:00 GMT'
-> HTTP 200,  x-ratelimit-used 437 -> 438
```

Ignored, and charged. [DOC] confirms this is by design: *"Conditional requests
for unsafe methods, such as `POST`, `PUT`, `PATCH`, and `DELETE` are not
supported unless otherwise noted in the documentation for a specific
endpoint."*

**`GET /graphql` is not an escape hatch.** It returns HTTP 200 and *does* carry
`etag: "253ff0a0b6…"` and `cache-control: private, max-age=60` — but it ignores
the `query` parameter entirely and returns the full 7.9 MB introspection
document. The ETag is byte-identical with a `query` parameter and without one
[LIVE], which is the proof. Cost measured cleanly against `/rate_limit` before
and after: **1 point** (582 → 583). Conditional requests are available for
GitHub's *schema* and for nothing else.

**No directive.** Full live introspection of `__schema.directives` [LIVE]:

```
deprecated(reason)   include(if)   oneOf()   skip(if)   specifiedBy(url)
```

Five. No `@cacheControl`, no `@defer`, no `@stream`, no `@live`, nothing that
expresses "only if changed".

**No `since` on the connection the census uses.** Live introspection of
`Repository.pullRequests` arguments [LIVE]:

```
states  labels  headRefName  baseRefName  orderBy  after  before  first  last
```

`IssueOrderField` is `CREATED_AT | UPDATED_AT | COMMENTS` [LIVE] — you can
*order* by update time, which is what `CENSUS_QUERY` already does, but you
cannot *bound* by it. `Repository.issues` does take `filterBy: IssueFilters`
which has `since: DateTime` [LIVE], but GraphQL models `Issue` and
`PullRequest` as distinct types and that connection carries no pull requests, so
it is a dead end.

**What GraphQL has instead is a server-side filter, not a conditional
request** — the search connection with an `updated:` qualifier. This is the
finding that decides the ticket. One request, all 18 GitHub projects, everything
that moved since the last census, reviews included [LIVE]:

```
search(query: "repo:… ×18  is:pr updated:>=2026-08-20", type: ISSUE, first: 100)

cost            1
issueCount      81
returned        81
hasNextPage     false
review acts     152
per repo        pok-auctions 25, pok-auctions-automation-tests 15, openhands 8,
                bond-frontend 7, holiwise-app 6, kesh-back 5, bond-backend 5,
                oddsy-backend 2, oddsy-frontend 2, holiwise-chat-api 2,
                nebula-web-ssr 1, oddsy-gateway 1, tokitoki 1, kesh-front 1
```

**One point, against 27 for the full walk.** Its limits, measured:

- **1000-result paging cap**, reproduced live: `after: "Y3Vyc29yOjEwMDA="` on a
  452,161-hit query returns `hasNextPage: false, endCursor: null` [LIVE].
  `issueCount` itself is uncapped and honest.
- **Index-backed, so eventually consistent.** `updated:>=` is inclusive: a pull
  request updated at 09:13:40Z was returned by `updated:>=2026-08-26T09:13:40Z`
  at 09:21:28Z, 09:21:49Z and 09:22:11Z [LIVE]. No lag was *observed*, but none
  was tightly bounded either — treat the search index as up to minutes behind
  and let the overlap margin from §4 absorb it.
- Charged against the `graphql` bucket at cost 1, not the 30/min REST search
  bucket [LIVE].

**GitLab, for contrast, has the filter GitHub lacks.** Live introspection of
gitlab.com's schema shows `Project.mergeRequests` accepting
`updatedAfter: Time` and `updatedBefore: Time` (alongside `createdAfter`,
`mergedAfter`, `closedAfter`, `deployedAfter`) [LIVE], and REST
`/projects/:id/merge_requests?updated_after=2026-08-26T00:00:00Z` works and
filters correctly [LIVE]. So on GitLab the incremental census needs no search
qualifier at all — just an argument on the connection `CENSUS_QUERY`
(`src/gitlab.ts:544-556`) already uses. That is the mirror image of §1: GitLab
loses the free 304 and wins the native `since`.

### 6. Whether response bodies are worth storing — no

Three reasons, in order of finality:

1. **The transport the census uses cannot be revalidated.** §5. A stored GraphQL
   response body has nothing to be conditional against. Storing it buys a local
   copy of data the store already holds in parsed, queryable form.
2. **Where revalidation *is* possible, the body is not what you store.** A
   conditional request needs a 32-byte ETag per (URL, credential) pair. A 304
   means "reuse what you have" — and what prq has is `census_pr` and
   `census_review` rows, not JSON. The bodies would be dead weight; the map
   already records the store as a full replace scoped to `(provider, repo)`
   (`src/store.ts:899-925`).
3. **The probe that would use an ETag is dominated by a cheaper one.** The
   `/issues?since=T` route already returns `[]` — 5 bytes — when nothing moved,
   so the ETag saves one core *request*, not bandwidth. And the GraphQL search
   route saves the request entirely by returning the answer.

So the driver's "cache" half has no cache in it. What the census actually needs
is a **watermark and a merging write** — the store *is* the cache, and keeping
it fresh incrementally is
[How a census becomes incremental](../tickets/0028-incremental-census.md). This
ticket's contribution to that one is concrete: the fetch is
`search(type: ISSUE, "…repos… is:pr updated:>=T")` on GitHub and
`mergeRequests(updatedAfter: T)` on GitLab; `T` must be
`max(updated_at) − margin` with a margin of at least 6 s and comfortably 5 min.

### 7. Where the hybrid would still earn its keep

Recorded so it is not re-litigated as if the answer were "conditional requests
are useless".

The one shape that genuinely wants a 304 is a **high-frequency liveness tick**:
if the drainer ever needs to ask "is anything happening at all" across every
project every 30–60 s, a 304 is free and a GraphQL point is not. At 34 projects
on a 60 s tick that is 2040 conditional requests per hour costing **0 primary
budget**, against 2040 GraphQL points — which would be 41 % of the hourly
GraphQL budget and is obviously untenable.

Whether such a tick exists is a scheduling question, not a cache question, and
it hangs on the drainer's shape. Two measurements to size it with, from the
driver's real projects [LIVE, 09:16Z]:

- Over the **6 days** since the 2026-08-20 census, **13 of 18** GitHub projects
  moved. A probe over that gap saves 5 walks out of 18 — not worth a transport.
- Over the **last hour**, only **2 of 18** had a pull request update
  (`pok-auctions` 09:13:40Z, `oddsy-gateway` 09:12:47Z). Over a **24-hour**
  window, 8 of 18. The shorter the tick, the more the free 304 is worth — which
  is the only regime where this question reopens.

Constraint if it does: [DOC] `X-Poll-Interval: 60` on the events endpoint, and
every 304 carries `cache-control: private, max-age=60, s-maxage=60`, so a
GitHub-side edge cache may answer a sub-60 s poll. Do not tick faster than 60 s.
And it would be GitHub-only, per §1.

## Bonus: an open gap on the other map closes

[0001b](0001b-graphql-query-budget.md) lists as an open gap: *"The 10s budget is
inferred from the correlation between elapsed time and failure across 12 runs,
not from documentation."* It is documented. [DOC]
[Rate limits and query limits for the GraphQL API](https://docs.github.com/en/graphql/overview/rate-limits-and-query-limits-for-the-graphql-api#timeouts)
— *"If GitHub takes more than 10 seconds to process an API request, GitHub will
terminate the request and you will receive a timeout response … you may receive
either a `502` or `504` status code."* The inferred budget was right, and the
502-as-HTML behaviour 0001b measured is the documented failure mode.

Also documented on that page, and relevant to
[How a throttle is classified](../tickets/0030-throttle-classes.md): exceeding
the **GraphQL** primary limit returns **HTTP 200** with an error body and
`x-ratelimit-remaining: 0`, while a secondary limit returns **200 or 403**. A
classifier that keys on status code alone cannot tell a GraphQL throttle from a
successful query.

## Open gaps

- **The `updated_at` bump on review submission is measured, not documented.**
  1238 of 1241 is strong but it is inference from observation, and GitHub could
  change the coalescing behaviour without notice. The 6-second window is an
  observed maximum over 1241 pull requests, not a guarantee. A deliberate
  controlled test — submit a review, watch `updated_at` — was not run: it is a
  write to a forge, which the map rules out of scope, and the observational
  evidence was strong enough to decide the ticket without it.
- **Search-index lag is unbounded upward.** No lag was observed, but no busy
  window happened to fall inside the measurement either. If 0028 leans on
  `search`, the margin should be sized against a real burst.
- **GitLab was measured unauthenticated.** The 304-counts-against-the-throttle
  finding was taken on the `throttle_unauthenticated_api` bucket (500/min). The
  authenticated bucket was not measured because
  the driver's `glab` token is expired. The counting *behaviour* is very
  unlikely to differ by bucket, but it is not verified.
- **The per-endpoint 900 points/minute secondary limit was not provoked.** The
  REST census numbers in §3 assume 1 point per GET, per [DOC], and that all 1616
  review calls count against one endpoint template. Neither was tested — and
  deliberately so, since provoking it would lock the driver's token out of
  unrelated work.
- **`census_run` holds 20 projects; `project` now holds 34.** Every count in §2
  and §3 is for the 20 with measured rows. The 14 added on 2026-08-20T14:29Z
  have no measured PR counts, so the real cost of the next full census is
  strictly higher than 34 pages.
