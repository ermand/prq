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

## The lie is fixed; the design question is still open (2026-08-26)

**Deliberately left open**, because the output of a prototype ticket is a
reaction and the driver has not seen it yet. What has been done is the half that
was not a design question: the interfaces are no longer lying.

### Done

- **Three states on the Settings row, not a spinner.** The `CENSUS` cell now
  reads `queued` for work waiting, `reading…` for work a drainer is holding,
  `due 14:46` for work deferred behind a stated interval, `failed` when the last
  attempt failed, and otherwise the age as before. Driven and screenshotted with
  one project in each state.
- **`failed` had to be added for a reason that is new**: since schema v7 the
  census age is the last *successful* read, so a project that has been failing for
  three days would otherwise render as untroubled.
- **`due` is a clock time, not an age.** `relativeAge` measures how long ago
  something was, so a job due in ten minutes first rendered as "0m" — and the
  driver's question is "wait, or intervene", which a wall-clock time answers.
  24-hour, because "02:46 PM" wrapped onto two lines in the 5rem column.
- **The aggregate rule is unchanged and still right.** `/repos` and the roster
  already show the *oldest* census, never the newest, which is the same rule the
  other map settled for a mixed board. Nothing about a queue changes it.
- **The CLI surface exists**: `prq queue` lists what is outstanding, with attempts
  and any held-by, and prints how much of the last minute the pacer has spent per
  provider.
- **Nothing was added to the Board.** It is a workspace about pull requests; the
  freshness of the census belongs where the census is managed.

### Still open, and it needs an eye rather than a decision

- Whether per-project freshness wants a visual weight at all, or whether an
  aggregate *"history is complete through <date>"* is the honest single number.
- Whether the driver can steer the queue from the interface — enqueue now, drop
  what is pending. It is a write to prq's own store, so the read-only rule does
  not forbid it, but nobody has asked for it.
- What the TUI does. Current answer: nothing, because it is a thing you open
  rather than a thing that watches, and stderr from a retry already lands on top
  of a painted screen. One line of freshness is the obvious candidate.
- What a first run looks like with an empty queue and no census yet.
