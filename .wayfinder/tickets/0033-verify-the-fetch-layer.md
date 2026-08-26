---
id: 0033
title: A throttle survived and an incremental census measured
parent: map-fetch
type: task
status: open
assignee: ~
blocked_by: [0027, 0028, 0029, 0030, 0031, 0032]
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
