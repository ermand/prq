---
id: 0031
title: What the drainer is, and how it starts and stops
parent: map-fetch
type: grilling
status: closed
assignee: Main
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

## Resolved and built (2026-08-26)

**There is no daemon, and that is the answer rather than a deferral.** The
reversal has been cashed in as the smallest of the three options the ticket
listed: a short-lived command that claims what it can and exits.

```bash
prq drain    # work through the queue and exit
prq census   # queue every tracked project, then do the same
```

Two things happened between the charting and now that make the smallest option
the *right* one rather than merely the cheapest. Ticket 0028 turned a census from
2m21s into one request per project, so there is no long-running work for a
long-lived process to manage; and ticket 0029 put the pacer inside the HTTP paths,
so the guarantee the daemon was going to provide — nothing bombards a forge — is
provided without it. A resident process would need a lifecycle, supervision, a
single-instance lock and a laptop-sleep story, and it would buy none of that back.

### The answers

- **What kind of process:** none. `prq drain` composes with the existing install
  (`bun link`, not a shipped binary) and with anything that can run a command on a
  schedule. The README documents an hourly `crontab` line and recommends
  **`prq census`** rather than `prq drain` for it, so a project whose job was
  dropped is queued again on the next tick.
- **How a second instance is prevented:** it is not — it is made harmless. The
  claim is one `BEGIN IMMEDIATE` transaction, so two drainers cannot take the same
  job; they simply take different ones. No lock file, no leader, nothing to
  elect. A claim left by a killed process becomes claimable again after
  `CLAIM_TIMEOUT_MS` (15 minutes), and **that timeout is the only cleanup that
  exists** — nothing sweeps, nothing watches for a pid.
- **What happens when nothing is scheduled:** exactly what happened before the
  queue existed. `prq census` enqueues *and* drains in one command, so a driver
  who installed nothing sees the same behaviour, and the queue is an
  implementation detail they never have to know about.
- **Where its output goes:** stdout and stderr, which is whatever the schedule
  captures — and, durably, the store: every attempt in `forge_request` with its
  class, and every project's outcome in `census_run`. "History stopped advancing
  three days ago" is answerable three ways without a log file: `prq queue` shows
  what is stuck and how paced the last minute was, `census_run.at` versus
  `attempted_at` shows a project that is being attempted and failing, and the
  Settings page already shows per-project census times.
- **The credential:** `denied` is terminal, so a drainer that wakes at 04:00 with
  an expired token spends **one** request per project learning it, records the
  failure, drops the job, and leaves the history alone. It does not retry into a
  shared per-IP bucket, and `prq census` re-queues the work whenever the driver
  next runs it with a live credential.
- **Allowed to sync the board:** **no**, confirmed explicitly and enforced by
  construction — the queue has exactly one job kind, `census`, and the drainer
  cannot express any other. The other map's *"sync is an explicit act"* rule
  stands; the map's fog entry is still the place to revisit it.
- **On a laptop:** sleep and wake need no handling, because nothing is resident —
  a missed tick is simply a later tick, and the watermark makes the catch-up
  cheap. No network is a `transient` failure: three quick attempts, then the job
  is released for the next run. **A captive portal is now its own case**: an
  unparseable 200 body means prq was not talking to the forge at all, so it is
  classified `transient` rather than `broken` — the one unparseable body worth
  trying again.
