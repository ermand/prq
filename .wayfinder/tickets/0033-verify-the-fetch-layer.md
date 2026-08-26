---
id: 0033
title: A throttle survived and an incremental census measured
parent: map-fetch
type: task
status: closed
assignee: Main
blocked_by: [0027, 0028, 0029, 0030, 0031]
---

## Question

The terminal ticket. Execution is carried by each ticket, so nothing is built
here — this is the measurement that decides whether the map reached its
destination or merely produced a design.

The map is done when all of this is on the record:

- **Before and after, on the driver's real 20 projects.** Requests, GraphQL
  points, wall time, and rows written — for a cold full census and for an
  incremental one immediately after. The baseline to beat is the measured one:
  2181 pull requests, 3565 review acts, ~55 pages, ~2m21s, ~55 points.
- **A throttle survived rather than reported.** A real 403 or 429, or one forced
  safely, that the drainer backs off from and then completes through — with the
  captured headers from
  [Record what a throttle actually said](./0027-record-a-throttle.md)
  showing the class it was assigned and the wait it chose.
- **A resumed walk.** A census killed mid-flight, restarted, and finishing
  without re-fetching what it already had — and the row counts proving it did not
  double-count reviews.
- **The invariants intact.** A partial scan still never commits as a baseline; a
  failed census still never replaces good history; `prq sync` is still an
  explicit act that no background process performs.
- **The store still readable under load.** A page load during the largest
  project's write shows the previous census whole, never an empty one.
- **GitLab exercised, not just designed for.** The 8 merge requests across two
  Free-tier projects go through the same queue, and the complexity ceiling and
  the 200-with-`errors[]` timeout are still refused rather than retried.
- **`bun run check` green** — `tsc --noEmit` on both roots, and `bun test`.

If any measurement contradicts a decision made earlier on this map, the finding
belongs on that ticket and in the map's *Decisions so far*, not buried here. The
other map has three cases of a decision falsified by running the thing; this one
should expect the same.

## Measured (2026-08-26)

Every number below comes from a copy of the driver's real store — **34 tracked
projects**, 32 GitHub and 2 GitLab — and from `forge_request`, which is now the
instrument as well as the log. "Forge time" is the sum of `ms`; "pacing" is the
sum of the gaps between one request ending and the next starting.

### Before and after

| | Requests | Points | Forge time | Pacing | Wall | Pull requests read |
| --- | --- | --- | --- | --- | --- | --- |
| Cold, watermarks cleared | 44 | 42 | **124.8s** | 93.9s | **3m39s** | 2486 |
| Incremental, immediately after | 34 | 32 | **19.9s** | 5.2s | **25.1s** | **4** |

Rows after each run were identical — 2486 pull requests, 3671 review acts, 33
contributors — so the incremental run re-read four moved pull requests and
doubled nothing.

Three readings, and the second is the one that matters:

- **Forge time fell 6.3×, wall time 8.7×.** A project that has been censused once
  costs one request until it moves.
- **Points barely moved: 42 → 32.** That is not a disappointment, it is 0023's
  central finding landing: points were never the constraint. The saving is in
  *response time*, which is what the binding secondary rule is denominated in.
- **The cold run is now slower in wall time than the 2m21s baseline** — 3m39s —
  and that is the trade being made deliberately. The old run spent ~140s of forge
  time in 141s of wall: ~99% of the invisible allowance, continuously, which is
  why the driver was throttled while the points budget read 5000/5000. This one
  spends 124.8s across 218.7s, **57%**, because the pacer made it. A cold census
  is a once-per-project event; the steady state is 25s.

### A resumed walk

A `--full` run of all 34 projects was killed with SIGTERM after 50s and 20
requests, then resumed with `prq drain`:

- **Rows across the interruption: 2486 / 3671 before, 2486 / 3671 after.** Nothing
  doubled, nothing lost.
- The resume did **23** requests, not 44: the projects already finished were not
  re-fetched, because a finished job is deleted and a finished project has a
  watermark.
- 16 jobs survived the kill. Fifteen were picked up immediately; the sixteenth was
  still marked claimed by the dead process — `prq queue` names it and its pid —
  and waits out `CLAIM_TIMEOUT_MS` before anybody may take it. **That is the
  designed answer to a stale claim** and the cost is one project delayed by 15
  minutes. A signal handler that released claims on SIGTERM would remove even
  that; it is not built, because the timeout is what makes the guarantee
  unconditional and a handler would only make the common case tidier.

### The store under load

Read repeatedly from a second process while the largest project's census was
being written: **336 pull requests and 1140 reviews on every read**, and
2486/3671 during the 34-project run. Never an empty count, never a partial one —
matching what 0026 measured with 2700 reads across a deliberately stalled write.

### Invariants intact

- **A failed project never replaced good history.** Both GitLab projects failed
  `denied` on every run; their stored rows and their `at` are untouched, and only
  `attempted_at` moved.
- **A partial scan still never commits as a baseline** — unchanged, and still
  covered by test.
- **`prq sync` is still an explicit act.** The queue has exactly one job kind and
  the drainer cannot express another, so no background path can sync the board.
- **`bun run check` green**: `tsc --noEmit` on both roots, 559 tests.

### Not verified, and why

- **A real 403 or 429 never arrived.** It could not honestly be forced: the safe
  reproduction 0023 used answers from the *unauthenticated* 60/hour IP bucket,
  which is shared with every other tool on this machine, and burning it to
  manufacture evidence would be the exact behaviour this map exists to stop. What
  *is* on the record: `denied` and `transient` classified and handled live, the
  full classifier tested against all seven shapes 0023 and 0025 measured, and —
  the point of the pacer — a duty cycle that makes the throttle less likely to
  happen at all. The instrumentation from 0027 means the next one is evidence
  rather than anecdote.
- **GitLab was exercised only as far as its dead credential allows.** Both
  projects returned 401, were classified `denied`, were not retried, and were
  billed to the unauthenticated per-IP bucket exactly as 0025 predicted — which
  is itself a live confirmation. The complexity ceiling and the
  200-with-`errors[]` timeout are covered by unit tests against the measured
  shapes, not by live traffic. Closing that gap needs `glab auth login`, which is
  interactive and the driver's to run; the map already tracks it.

### What this measurement falsified

**The request log was lying about its own numbers, and the pacer was eating its
own tail.** The clock started *before* the pacing wait, so `ms` included the wait
— which meant prq's own waiting was recorded as time spent on the forge, and the
pacer read it back as spend and waited more. It showed up as an absurd figure: a
3-project census reporting 93.1s of "forge time" in 93.5s of wall, a 99% duty
cycle that the pacer was supposedly preventing. Fixed by stamping `at` and
starting the clock after the wait; the same run then measured 43.8s of forge time,
28.7s of pacing, 60% duty. **Every "before" number on this map that came from
`ms` was collected after that fix.**
