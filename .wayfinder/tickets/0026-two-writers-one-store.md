---
id: 0026
title: Whether two processes can write this store safely
parent: map-fetch
type: research
status: closed
assignee: Main
blocked_by: []
---

## Question

A background drainer makes prq a **multi-process writer** for the first time.
Today the writers are mutually exclusive by accident: you run `prq sync`, or
`prq census`, or the web server, one at a time. The drainer runs while you use
the tool, so `writeCensus` — a delete-then-insert transaction that can carry
3309 rows (`src/store.ts:899-968`) — will overlap a page load.

This is research, not design: measure what `bun:sqlite` actually does here
before anybody decides how the drainer writes.

Resolve:

- **What journal mode the live store is in.** `.prq/state.db-wal` and `-shm`
  exist, so WAL appears to be on — but find where it is set. If nothing sets it,
  it was inherited or defaulted, and that is a fragile foundation.
- **What `bun:sqlite` does on contention.** Its default `busy_timeout`, whether
  it is settable, and what a writer sees when another writer holds the lock:
  `SQLITE_BUSY` thrown, blocked, or silently retried. Cite the Bun source or
  docs, then confirm by forcing the collision — two processes, one long
  `writeCensus`-shaped transaction, one concurrent read and one concurrent write.
- **Whether a reader can be starved or can read a torn state.** In WAL a reader
  should see the pre-transaction snapshot; verify that a page load during a
  3309-row replace sees the old census whole rather than an empty one, because
  the web front-end reads the same tables the drainer would rewrite.
- **How long the largest census transaction actually holds the write lock.**
  Measured, on `nebulaltd/pok-auctions` (314 pull requests, 1115 reviews) and on
  the largest configured project. If it is tens of milliseconds the problem is
  theoretical; if it is seconds, the drainer's transaction granularity becomes a
  real design constraint.
- **Whether any code path opens the store read-only**, and whether the web
  server holds a connection open for its process lifetime. A long-lived reader
  in WAL prevents checkpointing and the file grows.
- **What happens to a queue table under the same contention** — many small
  writes claiming and completing items, rather than one huge one. Whether
  claiming an item needs `IMMEDIATE` to avoid two drainers taking the same work.

## Resolution

**Two writers are safe, and the danger is somewhere else entirely.** All writes
were measured on a `/tmp` copy; the live store was verified untouched by md5.

- **WAL is set in code**, `src/store.ts:602`, preceded by
  `PRAGMA busy_timeout = 5000` at `:601` — not inherited, so the foundation is
  not fragile. But WAL is persistent in the file while **`busy_timeout`,
  `foreign_keys` and `synchronous` are per-connection and reset on every fresh
  handle**: a drainer that does not go through `Store.open` inherits *no* retry
  at all.
- **`bun:sqlite` defaults `busy_timeout` to 0**, settable only by pragma, and
  Bun never installs a busy handler — the sole `sqlite3_busy_timeout` call in
  `JSSQLStatement.cpp` sets it to 0 for an exit-time checkpoint. Against a
  1500ms held `BEGIN IMMEDIATE`: timeout 0 threw `SQLITE_BUSY` in 1.0ms; timeout
  5000 blocked 1201.5ms then succeeded; a concurrent read succeeded in 0.3ms.
  And **blocking is a JS-thread block**, because `bun:sqlite` is synchronous — a
  5s `busy_timeout` is a 5s freeze of the drainer, not a background wait.
- **`db.transaction(fn)` emits plain `BEGIN`, which is DEFERRED**, so
  `writeCensus` and `commit` take the write lock at their first write statement
  rather than at `BEGIN`. The trap: a read-then-write transaction fails with
  **`SQLITE_BUSY_SNAPSHOT` (errno 517), which the busy handler does not retry** —
  measured failing in 0.2ms with `busy_timeout` explicitly at 5000. **No timeout
  value fixes it**; only `BEGIN IMMEDIATE` does. Both errnos carry the identical
  message `database is locked`, so only `error.errno` tells 5 from 517.
- **No torn reads, proven against a deliberately stalled transaction.**
  `writeCensus`'s exact statement sequence was replayed with a 1200ms stall
  between the DELETEs and the INSERTs, writing back 200 of pok-auctions' 314 rows
  so the committed count would differ. 2700 fresh-connection reads across the
  1231ms window saw exactly two states — 314/1115 then 200/1115 — never zero,
  never intermediate, zero errors. **No advisory lock or generation column is
  needed** for [How queue state surfaces](./0032-surfacing-queue-state.md)'s
  concurrent page load.
- **The write lock is held for tens of milliseconds, so the contention problem
  is theoretical.** Real `writeCensus` on its own stored rows: pok-auctions
  (314 PRs, 1115 reviews) 13.03ms cold then ~5.7ms; observed from outside, a
  14.4ms `SQLITE_BUSY` window against a 13.89ms transaction. **The whole
  20-project census holds the write lock for 92.2ms in total**, worst single
  9.53ms. Do not split `writeCensus` for concurrency's sake.
- **The real cost is a global recompute, and it lands on
  [How a census becomes incremental](./0028-incremental-census.md).**
  `github:ermand/kesh-back`, with **1 pull request and 0 reviews**, cost 9.53ms
  — more than the largest project. `writeCensus` ends with
  `DELETE FROM contributor` plus `RECOMPUTE_CONTRIBUTORS`
  (`src/store.ts:967-968`), a scan over *every* census row: 14.23ms cold then
  ~3.1ms over 2067 pull requests and 3565 reviews, more than half of a
  pok-auctions transaction, ~60ms of the 92ms census, **paid 20 times per run**.
  An incremental census writing a five-row delta still pays a full-corpus scan
  per project unless this is hoisted out of the per-project transaction or made
  incremental itself.

Full findings, with reproduction commands:
[0026-two-writers-one-store](../research/0026-two-writers-one-store.md).
