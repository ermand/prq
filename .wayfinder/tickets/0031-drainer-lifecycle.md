---
id: 0031
title: What the drainer is, and how it starts and stops
parent: map-fetch
type: grilling
status: open
assignee: ~
blocked_by: [0026, 0029]
---

## Question

Charting reversed the other map's *"Background daemon"* out-of-scope line for
this and nothing else. The reversal has to be cashed in as something concrete
enough to install, and it is blocked on the queue's contract and on knowing what
two writers do to the store.

Resolve:

- **What kind of process it is.** A long-lived `prq daemon` you start, a
  launchd/systemd agent installed once, or a short-lived drainer invoked on a
  schedule that claims what it can and exits. The last is the smallest — no
  lifecycle, no supervision, and it composes with the existing install, which is
  `bun link` rather than a shipped binary. The first gives immediate reaction and
  needs everything the other two avoid.
- **How a second instance is prevented.** Two drainers claiming the same item is
  the classic failure. Whether the lock is a store row, an advisory file lock, or
  the claim transaction itself — and what a stale claim from a killed process
  looks like, and who clears it.
- **What happens when the drainer never runs.** `prq census` must still work for
  someone who installed nothing, or the reversal has quietly made the tool
  require a daemon. Decide whether the foreground command drains the queue
  itself, enqueues and returns, or refuses.
- **Where its output goes.** A background process that fails silently is worse
  than a foreground one that fails loudly. A log file, the store, or the system
  log — and how the driver finds out that history stopped advancing three days
  ago.
- **What it does about the credential.** Tokens come from spawning `gh auth
  token` and `glab`. A drainer running at 04:00 with an expired token is the
  documented failure mode, not a hypothetical: it has already happened once
  mid-operation.
- **Whether it is allowed to sync the board.** The default is no — the other
  map's *"sync is an explicit act"* rule protects the diff baseline, and the
  census does not touch it. Confirm the boundary explicitly here rather than
  leaving it to be eroded later, and note that the fog entry
  *"Whether the board sync joins the drainer"* on the map is the place to revisit
  it.
- **How it behaves on a laptop.** Sleep, wake, no network, a network that
  resolves but returns captive-portal HTML. The last one matters because a
  non-JSON body is already a distinct failure in `post()`.
