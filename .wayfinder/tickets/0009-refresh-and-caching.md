---
id: 0009
title: Failure handling and retry on a sync
parent: map
type: grilling
status: open
assignee: ~
blocked_by: [0013]
---

## Question

**Narrowed 2026-08-07.** This ticket was written when the plan was a 15-minute
JSON cache. The destination has since widened: state lives in SQLite, sync is an
explicit act, and the diff between syncs is the point. Most of what this ticket
asked now belongs elsewhere and must not be answered twice:

- Persistence, form, retention, migration → *What the store holds, and for how long*
- Launch behaviour, staleness display, first run, partial sync → *What sync is, and what the first one does*
- The 15-minute TTL → superseded; sync is on demand, so there is no TTL to expire.

What remains here is only how a failing sync behaves:

- Whether an HTML 502 from an over-budget query is retried automatically, with
  what backoff, and how many attempts. Two queries at cost 1 each make a retry
  nearly free, which argues for retrying rather than degrading.
- Whether a retry is even likely to succeed, given the failure is a server-side
  execution budget rather than a transient network fault.
- What the driver sees while a retry is in flight, and what they see when it is
  exhausted.
- Whether a failure is recorded in the store at all — a log of failed syncs would
  explain a suspiciously old baseline, but it is state nobody has asked for.
- Whether a sync can be cancelled mid-flight, and what that leaves behind.

The load-bearing constraint, settled in *What sync is, and what the first one
does*: **a failed or partial sync must never be committed as a baseline**, or
every later diff inherits the hole.

## Answered elsewhere, 2026-08-26 — read this before picking it up

[How a throttle is classified, and what each class does](./0030-throttle-classes.md)
settled retry policy for **all** of prq's traffic, not just the sync, and built
it. Five of the six bullets above are closed by it:

- **Is a 502 retried, with what backoff, how many attempts?** No, and this
  ticket's reasoning was wrong. It argued that two cost-1 queries make a retry
  nearly free; the scan page actually costs **2**, and a *timed-out* query is
  billed its declared cost **plus ten**. More importantly the failure is not
  transient: an identical query 502'd identically four times 60s apart, while the
  same query at `first: 25` returned 200 in 5.88s. So a 502 is classified
  `too-fat` and answered by **halving the page**, down to a floor of 25 — never
  by waiting.
- **Is a retry likely to succeed?** Only for a genuinely transient failure, which
  is now its own class and does back off — 500ms, doubling, jittered, three
  attempts.
- **What the driver sees while a retry is in flight.** Every failed attempt
  prints its class, its attempt number and any stated `retry-after` on stderr as
  it happens, for `prq sync` and `prq census`. A silent pause is
  indistinguishable from a hang, so there are no silent pauses.
- **Is a failure recorded in the store at all?** Yes, since
  [0027](./0027-record-a-throttle.md): every request, successful or not, with its
  status, headers, class, attempt and timing, in a bounded `forge_request` table.
  This is no longer "state nobody has asked for" — it is how a throttle stops
  being anecdote.
- **Can a sync be cancelled mid-flight?** Yes, and a wait is abortable too: a
  Ctrl-C during a backoff is immediate rather than deferred to the end of the
  sleep.

**What is left here is the sync-facing UX half only**: what the *board* shows
when a sync fails or is exhausted — the header, the failure line, whether a stale
baseline is called out — and whether the TUI surfaces retries at all, given
stderr lands on top of a painted screen. The load-bearing constraint is
unchanged and still enforced: a failed or partial sync is never committed as a
baseline.
