---
id: 0030
title: How a throttle is classified, and what each class does
parent: map-fetch
type: grilling
status: open
assignee: ~
blocked_by: [0023, 0025, 0027]
---

## Question

`post()` collapses every remote failure into one of four strings
(`src/github.ts:114-138`). That is why the throttle the driver hit left no
usable trace. Blocked on the documented signals, the GitLab signals, and on
having captured a real failure with its headers intact.

Resolve:

- **The classes.** At minimum: primary budget exhausted (wait until a known
  reset), secondary limit (obey `Retry-After`, then back off), execution-budget
  502 (waiting cannot help — only a thinner query or a smaller page can),
  HTTP 200 with partial `errors[]` (already refused, correctly), credential
  expired or revoked (retrying is pointless and it has happened to the driver's
  GitLab token mid-operation), and genuine transient network failure. Decide
  whether that list is right and whether any two classes collapse.
- **What each class does**, precisely: how long, how many attempts, with what
  jitter, and what the ceiling is. A backoff with no ceiling is a hang.
- **Whether a class is a property of the request or of the provider.** A 502 on
  the census query means the *query* is too fat; a secondary limit means the
  *provider* wants everybody to slow down. The first should shrink a page size,
  the second should pause the whole drainer. Getting these the wrong way round
  means either hammering a wall or throttling work that would have succeeded.
- **What a refusal still refuses.** The rule that must survive: a partial scan is
  never committed as a baseline, and a partial census never replaces good
  history. Retry must not become a way to accumulate a partial result across
  attempts and commit it as whole.
- **What the driver sees.** During a backoff in a foreground command, and after
  a drainer has been waiting for twenty minutes with nobody watching. A silent
  pause and a hang are indistinguishable from the outside.
- **Whether a cancelled operation and a backing-off one are the same thing.**
  `signal?.throwIfAborted()` already guards between pages. A Ctrl-C during a
  15-minute sleep must be immediate, not deferred to the next attempt.
- **Where this leaves
  [Failure handling and retry on a sync](./0009-refresh-and-caching.md)**
  on the other map — it asks the 502-retry question for the sync specifically.
  Answer it here for all traffic and say so on that ticket, or explicitly leave
  the sync-facing UX half to it. Do not answer it twice.
