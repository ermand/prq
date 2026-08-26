---
id: 0024
title: Whether a request can be free
parent: map-fetch
type: research
status: closed
assignee: Main
blocked_by: []
---

## Question

The driver's framing was "cache and queues". The queue half is charted; this is
the cache half, and it has to be decided on evidence rather than instinct,
because the obvious form of HTTP caching is unavailable: prq speaks GraphQL over
POST, so there is no ETag, no `If-None-Match`, and no 304.

Resolve:

- **Whether a conditional request against GitHub costs no rate-limit budget.**
  The claim to verify is that a 304 does not decrement the remaining allowance.
  Confirm it against primary sources *and* live, by reading
  `x-ratelimit-remaining` across a pair of requests.
- **Which REST endpoints could serve the census**, at what request count, and
  whether they support ETags: listing pull requests in all states, and listing
  reviews per pull request. Note the shape of the problem — reviews are
  per-PR on REST, so 2181 pull requests could mean thousands of requests where
  GraphQL needs ~55.
- **Whether that trade is ever worth it.** A REST census would use far more
  *requests* but possibly far fewer *points*, and the two limits are enforced
  differently. Compute both sides for the driver's real 20 projects rather than
  in the abstract, and be willing to conclude that it is not worth it.
- **Whether a hybrid exists** — REST with ETags to answer the cheap question
  "did anything in this repo change since we last looked", used to decide whether
  to spend a GraphQL page at all. `GET /repos/{owner}/{repo}/pulls?sort=updated`
  is the obvious candidate. Verify whether a 304 there is a trustworthy "nothing
  moved" signal, including for reviews on already-updated pull requests.
- **What GraphQL offers instead of a 304**, if anything: any field or directive
  that lets a client say "only if changed". If the answer is nothing, record it
  as proven by exhaustion, the way the other map recorded `involves:@me` having
  no GitLab equivalent.
- **Whether response bodies are worth storing at all.** If nothing can be
  conditionally requested, then "cache" collapses into "the store already is the
  cache", and the whole cache half of the ask is answered by
  [How a census becomes incremental](./0028-incremental-census.md)
  instead. Say so plainly if that is where the evidence lands.

## Resolution

**Both halves of the ticket are refused, and the refusal handed over the
incremental mechanism the map actually needed.**

- **A 304 is free on GitHub, proven airtight.** Eight consecutive conditional
  GETs held `x-ratelimit-used` pinned at 76 and `remaining` at 4924; the next
  unconditional GET moved it to 77. GitHub's ETag is a pure content hash — three
  URL spellings of one query gave byte-identical ETags, and an empty `[]` body
  gave the *same* ETag on two different repos and two different endpoints, so
  "nothing here" has a globally constant ETag.
- **A REST census is refused on measured numbers.** 34 list pages plus 2181
  per-PR review calls = **2215 requests against 34 GraphQL pages**, 65:1, and
  ~27 minutes for the 18 GitHub projects alone versus a measured 2m21s for the
  whole GraphQL census. It is not cheaper on any axis: 1643 requests is 33% of
  the core budget per census against GraphQL's 0.7%, and 2215 secondary points
  against 34.
- **The ETag hybrid probe is trustworthy, and refused on value.** It would buy
  **zero** points rather than one, because the finding below replaces it — in
  exchange for 18 requests per tick, 18 stored ETags, a second transport inside
  the queue, and a signal that still has to be followed by the GraphQL request.
  ~34 points per hour out of 5000 is not a reason to own a second transport.
- **GraphQL has no conditional request, proven by exhaustion.** `POST /graphql`
  emits no `etag`, `last-modified` or `cache-control`; `If-None-Match` and
  `If-Modified-Since` are ignored *and charged*. The schema holds exactly five
  directives, none of them conditional, and `Repository.pullRequests` takes no
  `since`/`updatedAfter`/`filterBy`. `GET /graphql` is not a query transport at
  all — it ignores the `query` parameter and returns the 7.9MB introspection
  document.
- **What GraphQL offers instead is a server-side filter, and it decides the
  ticket.** One `search(type: ISSUE, "<18 repo: qualifiers> is:pr
  updated:>=2026-08-20")` returned **all 81 pull requests that moved in 6 days,
  with all 152 review acts, `hasNextPage: false`, at cost 1 point** — against 27
  for the full walk. Measured caps: paging stops at 1000 results, the index is
  eventually consistent, and `updated:>=` is inclusive. This is the same shape
  the scan already uses, so it needs no new transport.
- **Reviews do bump a pull request's `updated_at`** — undocumented, and measured
  on 1238 of 1241 pull requests carrying reviews across 20 repositories. The
  three exceptions are bursts of `COMMENTED` reviews coalesced into one bump,
  leaving trailing members 1s, 1s and 6s past `updated_at`; durable proof is
  `nebulaltd/pok-auctions#240`, still unchanged fifteen days later. So a probe is
  safe — every burst produces at least one bump — but **a watermark set to
  exactly `max(updated_at)` would permanently skip trailing reviews.** A margin
  is required; 6s is the measured floor and 5 minutes also absorbs edge-cache and
  search-index lag.

So **"cache" collapses into "the store already is the cache"**, and the cache
half of the driver's ask is now
[How a census becomes incremental](./0028-incremental-census.md)'s to answer,
with the `search(updated:>=)` mechanism and the 5-minute margin handed to it.

Full findings:
[0024-conditional-requests](../research/0024-conditional-requests.md).
