---
id: 0032
title: How queue state and continuous freshness surface
parent: map-fetch
type: prototype
status: open
assignee: ~
blocked_by: [0029, 0031]
---

## Question

Once a drainer exists, the interfaces are lying. Pages currently show a census
age derived from `census_run.at` — one timestamp per project, meaning "when we
last walked the whole thing". With a paced queue, history advances continuously
and unevenly: one project fresh from ten minutes ago, another waiting behind a
backoff since yesterday.

A prototype rather than a discussion, because "how should it look" is the
question, and the existing design system already fixes the geometry — one 80rem
frame, 48px nav, 56px toolbar, 40px row, values in
`web/src/components/system.ts`, not copied Tailwind strings.

Resolve, by making something to react to:

- **What replaces a single census age.** Per-project freshness, an aggregate
  "history is complete through <date>", or an explicit queue depth. The other
  map already settled the analogous rule for a mixed board — show the *oldest*
  baseline, never the newest, because a fresh half must not hide a stale one.
- **Whether waiting is visible, and how.** A project paused behind a
  `Retry-After` until 14:20 is a different state from a project nobody has
  queued, and both are different from a project that failed permanently. Three
  states, not a spinner.
- **Where it lives.** The existing 2px status edge on Settings rows, a queue
  panel, a line in the toolbar, or nothing at all on the Board — which is a
  master/detail workspace about pull requests and may not want to talk about
  fetching.
- **What the TUI does.** It cannot preserve state across a reload the way the web
  front-end can, and it is a thing you open rather than a thing that watches.
  Possibly the honest answer is one line of freshness and nothing else.
- **Whether the driver can steer the queue from the interface** — enqueue a
  project now, or drop what is pending. This is a write, but a write to prq's own
  store rather than to a forge, so the read-only rule does not forbid it.
- **What a first run looks like** with an empty queue, no drainer installed, and
  no census yet. The other map has this as open fog for the board; here it is
  concrete because the answer is a screen.
