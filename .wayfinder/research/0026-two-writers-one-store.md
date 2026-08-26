# Two writers, one store — measured

Answers [0026](../tickets/0026-two-writers-one-store.md). Run 2026-08-26 on
macOS 25.2.0 / Apple M4 Pro, **Bun 1.4.0** (revision
`34cbb9a40b4bd1bd767d134a7065e66c2432a676`), Apple system **SQLite 3.51.0**.

Every write landed on a **copy** of `.prq/state.db` in `/tmp` (main file plus
`-wal` and `-shm`). The live store was read once, to copy it, and never opened
by this work. `src/` was read and imported, never modified — the census timings
below call the *real* `Store.writeCensus`.

## Summary

- **WAL is set in code, not inherited.** `src/store.ts:602`, right after
  `PRAGMA busy_timeout = 5000` on the line before it. Not a fragile default.
- **`bun:sqlite` leaves `busy_timeout` at 0** — the comment at
  `src/store.ts:598-600` is correct, and prq is already the thing that fixes it.
  At 0 a losing writer throws `SQLITE_BUSY` in **1 ms**. At 5000 it **blocks the
  JS thread** for the holder's remaining lifetime and then succeeds.
- **A reader never sees a torn census.** 2700 reads spanning a deliberately
  1231 ms-long 314→200-row replace saw exactly two states and no third.
- **The largest real census transaction holds the write lock ~6 ms**
  (13.9 ms cold; 14.4 ms observed from outside). A whole 20-project census is
  **92 ms** of write lock in total. Transaction granularity is *not* a design
  constraint.
- **The one thing that does stall a page load for a whole second is
  `Store.close()`.** Its `PRAGMA wal_checkpoint(TRUNCATE)` waits on the busy
  handler: measured **1197.6 ms** blocked against a 1500 ms write lock, while
  every read in `Store.open` finished in ≤0.5 ms. This is the real contention
  bug, and it exists today.
- **`BEGIN IMMEDIATE` is required for claiming.** No transaction at all
  double-claimed **200 of 200** items across three workers. Plain `BEGIN` —
  which is what `db.transaction()` emits — is *safe* but threw **5025
  exceptions for 2000 successful claims**, and `SQLITE_BUSY_SNAPSHOT` is not
  retried by the busy handler at any timeout. `IMMEDIATE`: zero of either.
- **A long-lived reader is a 274× WAL amplifier.** Same 400 writes:
  24 KB of WAL with no reader, **6.8 MB** with one held read snapshot, with every
  checkpoint reporting `checkpointed: 0`.

## Reproduction

```bash
# 0. copy the store; never experiment on .prq/state.db
T=$(mktemp -d /tmp/prq-0026-XXXX)
cp .prq/state.db "$T/state.db"
cp .prq/state.db-wal "$T/state.db-wal"
cp .prq/state.db-shm "$T/state.db-shm"
sqlite3 "$T/state.db" "CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY, v TEXT);"
export DB="$T/state.db"

# 1. journal mode, straight out of the file header (18-19 == 2 2 means WAL)
od -An -tu1 -j 18 -N 2 "$DB"
sqlite3 "$DB" "PRAGMA journal_mode; PRAGMA busy_timeout; PRAGMA page_size;"

# 2-6. the harness below, written to /tmp/prq-0026-probe/
bun probe.ts defaults      "$DB"
bun probe.ts hold          "$DB" 1500 IMMEDIATE &   # holder
bun probe.ts write         "$DB" default            # loser, timeout 0
bun probe.ts write         "$DB" 5000               # loser, timeout 5000
bun probe.ts open-trace    "$DB" 5000               # which open/close stmt blocks
bun probe.ts census-write  "$DB" github nebulaltd/pok-auctions 7
bun probe.ts torn-write    "$DB" github nebulaltd/pok-auctions 1200 deferred 200 &
bun probe.ts census-watch  "$DB" github nebulaltd/pok-auctions 1800
bun probe.ts queue-setup   "$DB" 200
bun probe.ts queue-claim   "$DB" naked|deferred|immediate w1 /tmp/go   # x3, then
bun probe.ts queue-report  "$DB"
bun misc.ts  census-all    "$DB"                    # all 20 projects
bun misc.ts  readonly      "$DB"
bun churn.ts "$DB" 400                              # with/without longreader.ts
```

The harness is four throwaway Bun scripts; their full text is in
[Appendix: the harness](#appendix-the-harness) so a later session can re-create
them without re-deriving anything.

---

## 1. What journal mode the live store is in, and where it is set

**WAL, set explicitly in `Store.open`.**

Read out of the copied file with no prq code in the loop:

| Probe | Value |
| --- | --- |
| header bytes 18–19 (`read`/`write` format version) | `2 2` — WAL |
| `PRAGMA journal_mode` | `wal` |
| `PRAGMA page_size` | 4096 |
| `PRAGMA user_version` | 5 |
| `PRAGMA wal_autocheckpoint` | 1000 pages (~4 MB) |

The pragma is in the code, at `src/store.ts:592-607`, in a deliberate order:

```
592  const db = new Database(path, { create: true });
597  if (path !== ":memory:") await chmod(path, 0o600);
601  db.run("PRAGMA busy_timeout = 5000");
602  db.run("PRAGMA journal_mode = WAL");
603  db.run("PRAGMA foreign_keys = ON");
607  db.run("PRAGMA secure_delete = ON");
```

The comment at 593-596 explains the chmod-before-WAL ordering (SQLite copies the
main file's mode onto the sidecars), and 598-600 already names the finding this
ticket set out to measure: *"bun:sqlite leaves busy_timeout at 0, so any overlap
with another prq process throws SQLITE_BUSY on the first conflict with no
retry."* That is exactly right — see §2. Every migration fixture in
`src/store.test.ts` sets `PRAGMA journal_mode = WAL` too.

So the ticket's fear does not apply: **nothing here was inherited.** WAL mode is
also persistent in the file, per SQLite —

> The WAL journaling mode is persistent; after being set it stays in effect
> across multiple database connections and after closing and reopening the
> database.
> — [PRAGMA journal_mode](https://sqlite.org/pragma.html#pragma_journal_mode)

— so line 602 is a no-op on every open after the first. It is worth keeping as
the statement of intent for a database created some other way, and because
`busy_timeout` on the line above it is *not* persistent (below).

Two settings that look configured but are per-connection and reset on every
open, measured on a fresh handle to the copy: `busy_timeout` → 0,
`foreign_keys` → 0, `synchronous` → 1 (`NORMAL`, Apple's build default). Any new
process — a drainer — has to run `Store.open` or repeat the pragmas itself; the
file will not do it for them.

**Note on the numbers below:** at `synchronous = NORMAL` in WAL mode a commit
does not fsync, so every duration in §4 excludes fsync cost. That is the mode
prq actually runs in, so it is the honest number, but it is not the number you
would get at `synchronous = FULL`.

## 2. What `bun:sqlite` does on contention

**Default `busy_timeout` is 0. It is settable only via PRAGMA. A losing writer
gets a thrown `SQLITE_BUSY`, immediately.**

Sources, then the measurement.

- Bun's options object has no timeout: `DatabaseOptions` in
  `node_modules/bun-types/sqlite.d.ts` is `readonly`, `create`, `readwrite`,
  `safeIntegers`, `strict` — nothing else. The
  [reference block in Bun's SQLite docs](https://bun.com/docs/runtime/sqlite)
  matches.
- Bun never installs a busy handler on open. In
  [`src/jsc/bindings/sqlite/JSSQLStatement.cpp`](https://github.com/oven-sh/bun/blob/bun-v1.4.0/src/jsc/bindings/sqlite/JSSQLStatement.cpp)
  at tag `bun-v1.4.0`, the only `sqlite3_busy_timeout` call in the whole file is
  line 296, inside `Bun__sqliteCheckpointForTermination`, which sets it to **0**
  before a TRUNCATE checkpoint at process exit. Open uses
  `DEFAULT_SQLITE_FLAGS = SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE` (line 161).
- SQLite's default is therefore in force:
  > Calling this routine with an argument less than or equal to zero turns off
  > all busy handlers.
  > — [sqlite3_busy_timeout()](https://sqlite.org/c3ref/busy_timeout.html)
- `PRAGMA busy_timeout` is the documented substitute for bindings that do not
  expose the C call:
  > This pragma is an alternative to the `sqlite3_busy_timeout()` C-language
  > interface which is made available as a pragma for use with language bindings
  > that do not provide direct access to `sqlite3_busy_timeout()`.
  > — [PRAGMA busy_timeout](https://sqlite.org/pragma.html#pragma_busy_timeout)

Measured on a fresh `new Database(copy, { create: true })`:

| | |
| --- | --- |
| `PRAGMA busy_timeout` on a new connection | **0** |
| after `PRAGMA busy_timeout = 5000` | 5000 |
| on the next fresh connection | **0** — per-connection, never persisted |

Forced collision — one process holds `BEGIN IMMEDIATE` + an insert for 1500 ms,
a second process arrives 300 ms in:

| Contender | Outcome | Elapsed | Error |
| --- | --- | --- | --- |
| write, `busy_timeout` default (0) | **threw** | **1.0 ms** | `SQLiteError` `SQLITE_BUSY`, errno 5, `database is locked` |
| write, `busy_timeout = 5000` | **ok** | **1201.5 ms** | — |
| write, `busy_timeout = 500` | threw | 501.5 ms | `SQLITE_BUSY`, errno 5 |
| read, `busy_timeout` default (0) | ok | 0.3 ms | — (pre-commit snapshot) |
| write, under a held *read* snapshot, `busy_timeout = 0` | ok | 1.5 ms | — |

So: not silently retried, not a hang, and not a distinguishable error — the
message is the bare `database is locked` for both `SQLITE_BUSY` (5) and
`SQLITE_BUSY_SNAPSHOT` (517). Only `error.errno` / `error.code` tells them apart.

Two properties matter more than the error text:

1. **"Blocked" means the JS thread is blocked.** `bun:sqlite` is synchronous by
   design ("The API is synchronous and fast" —
   [Bun docs](https://bun.com/docs/runtime/sqlite)). The 1201.5 ms above is
   1201.5 ms in which that process ran no timers, served no requests and made no
   HTTP calls. A 5-second `busy_timeout` in a drainer is a 5-second freeze of the
   drainer, not a background wait.
2. **`db.transaction(fn)()` uses plain `BEGIN`, i.e. DEFERRED.** Bun's docs are
   explicit — `insertCats(cats); // uses "BEGIN"` — and
   [`src/js/bun/sqlite.ts:621`](https://github.com/oven-sh/bun/blob/bun-v1.4.0/src/js/bun/sqlite.ts)
   at `bun-v1.4.0` reads `default: Object.assign({ begin: db[kPrepareOwned]("BEGIN", 0) }, shared)`.
   `writeCensus` (`src/store.ts:900`) and `commit` therefore take the write lock
   at their **first write statement**, not at BEGIN. That is what makes §6 a real
   question.

And the one contention class `busy_timeout` cannot help with:

> The `SQLITE_BUSY_SNAPSHOT` error code is an extended error code for
> `SQLITE_BUSY` that occurs on WAL mode databases when a database connection
> tries to promote a read transaction into a write transaction but finds that
> another database connection has already written to the database and thus
> invalidated prior reads.
> — [SQLITE_BUSY_SNAPSHOT (517)](https://sqlite.org/rescode.html#busy_snapshot)

> The presence of a busy handler does not guarantee that it will be invoked when
> there is lock contention. If SQLite determines that invoking the busy handler
> could result in a deadlock, it will go ahead and return `SQLITE_BUSY` to the
> application instead of invoking the busy handler.
> — [sqlite3_busy_handler()](https://sqlite.org/c3ref/busy_handler.html)

Measured: `BEGIN` → `SELECT` → (another process commits) → `INSERT`, with
`busy_timeout = 5000` explicitly set, failed in **0.2 ms** with
`SQLITE_BUSY_SNAPSHOT` errno 517. The timeout was not consulted. **No timeout
value fixes a read-then-write transaction.**

## 3. Whether a reader can see a torn state

**No. It cannot, and this was tested against a transaction held open on purpose
rather than one that happened to be short.**

`writeCensus` is fast enough (§4) that a naive test would prove nothing by luck.
So the harness replays `writeCensus`'s exact statement sequence — `INSERT OR
REPLACE census_run`, `DELETE census_pr`, `DELETE census_review`,
`DELETE contributor`, then the row-by-row inserts — with a 1200 ms stall wedged
between the deletes and the inserts, and writes back only **200** of
`nebulaltd/pok-auctions`'s 314 PRs so the committed count differs from the
starting one. A reader that ever saw a third value would be seeing a torn state.

Reader = a fresh `new Database` per poll, which is what `withStore` does:

| Reader | Reads | Distinct states seen | Errors |
| --- | --- | --- | --- |
| raw connection, 1800 ms across a 1231 ms replace | **2700** | `314 prs / 1115 reviews` (2104), then `200 / 1115` (596) | 0 |
| real `Store`, 1600 ms across a 1218 ms replace | 379 | one value, unchanged | 0 |

Never zero. Never 314-and-a-bit. The count flips once, at commit. Same result
for the unmodified `writeCensus`: 1226 reads during a real 21.6 ms replace, all
`314/1115/32`.

This is WAL working as advertised — *"readers do not block writers and a writer
does not block readers"* ([WAL](https://sqlite.org/wal.html)) — and it holds
through `Store`'s per-request open/close as well as through a raw handle.

**But the same experiment found the actual bug.** Maximum single read latency:
**22.3 ms** raw, **1030.3 ms** through `Store`. A page load *can* be stalled for
a full second by a concurrent write — not while reading, but while closing.
`open-trace` replays `Store.open`'s prologue statement by statement against a
held 1500 ms write lock:

| Statement | no lock held | lock held, `busy_timeout=5000` | lock held, `busy_timeout=0` |
| --- | --- | --- | --- |
| `PRAGMA busy_timeout` | 0.1 ms | 0.1 ms | 0.1 ms |
| `PRAGMA journal_mode = WAL` | 0.9 ms | 0.5 ms | 0.4 ms |
| `PRAGMA foreign_keys = ON` | 0 ms | 0 ms | 0 ms |
| `PRAGMA secure_delete = ON` | 0 ms | 0 ms | 0 ms |
| `SELECT … FROM sqlite_master` | 0.2 ms | 0.3 ms | 0.2 ms |
| `PRAGMA user_version` | 0 ms | 0 ms | 0 ms |
| `CREATE TABLE IF NOT EXISTS` (no-op) | 0.1 ms | 0 ms | 0 ms |
| `CREATE INDEX IF NOT EXISTS` (no-op) | 12.6 ms¹ | 0 ms | 0 ms |
| `SELECT count(*)` | 0.1 ms | 0.1 ms | 0 ms |
| **`PRAGMA wal_checkpoint(TRUNCATE)`** | 5.9 ms | **1197.6 ms** | **0 ms** |

¹ first run actually built an index; the no-op cost is the 0 ms in the other
columns, which is why `Store.open`'s `INDEXES` block is free on an existing store.

Nothing in `Store.open` blocks. The blocker is `Store.close()`
(`src/store.ts:704`) — `PRAGMA wal_checkpoint(TRUNCATE)` acquires the writer lock
and, with a busy handler installed, waits for it. Bun's own source says so, in
the comment above the line that zeroes the timeout before its exit checkpoint:

> Zero `busy_timeout` first — TRUNCATE waits on readers via the connection's
> busy-handler, so a large user-set timeout plus a cross-process reader would
> stall `process.exit()`; with a zero handler TRUNCATE degrades to a passive
> checkpoint immediately.
> — [`JSSQLStatement.cpp:290-293`](https://github.com/oven-sh/bun/blob/bun-v1.4.0/src/jsc/bindings/sqlite/JSSQLStatement.cpp), `bun-v1.4.0`

`Store.close()` wraps the checkpoint in `try {} catch {}` with the comment *"A
checkpoint can legitimately fail if another process holds a read snapshot.
Losing it costs tidiness, not data."* That reasoning is right, but it assumed the
checkpoint would *fail*. With `busy_timeout = 5000` set eight lines earlier, it
does not fail — it waits, for up to five seconds, on every close.

## 4. How long the largest census transaction holds the write lock

**~6 ms warm, ~14 ms cold. Tens of milliseconds. The problem is theoretical.**

Real `Store.writeCensus`, fed the project's own stored rows read straight back
out of the copy — a genuine round trip, not synthetic data. Seven consecutive
reps per project, in one process:

| Project | PRs | Reviews | Rep 1 (cold) | Reps 2–7 |
| --- | --- | --- | --- | --- |
| `github:nebulaltd/pok-auctions` | 314 | 1115 | **13.03 ms** | 5.60–5.85 ms |
| `github:nebulaltd/oddsy-backend` | 323 | 700 | 7.35 ms | 4.96–5.11 ms |
| `gitlab:…/kesh/kesh-back` | 329 | 191 | 6.28 ms | 4.18–4.52 ms |

Observed **from outside**, by a second process spinning writes at
`busy_timeout = 0` and bracketing its first and last `SQLITE_BUSY`: a single
`writeCensus` of pok-auctions produced a **14.4 ms** window of refusal against a
13.89 ms transaction. The write lock is held for the transaction and not a
millisecond longer.

A whole census — all 20 configured projects, one `writeCensus` each:

**92.2 ms total write lock, worst single transaction 9.53 ms.**

| Project | PRs | Reviews | ms |
| --- | --- | --- | --- |
| `github:ermand/kesh-back` | **1** | **0** | **9.53** |
| `gitlab:…/kesh/kesh-back` | 329 | 191 | 9.36 |
| `gitlab:…/kesh/kesh-front` | 236 | 141 | 6.43 |
| `github:nebulaltd/pok-auctions` | 200 | 1115 | 5.80 |
| `github:nebulaltd/bond-backend` | 186 | 169 | 5.54 |
| `github:nebulaltd/oddsy-backend` | 323 | 700 | 5.31 |

The top row is the interesting one: **a project with one PR and no reviews cost
more than the biggest project in the set.** The cost is not the project's rows.
`writeCensus` ends with `DELETE FROM contributor` + `RECOMPUTE_CONTRIBUTORS`
(`src/store.ts:967-968`), a scan over *every* census row in the database. Timed
alone, inside its own transaction, over all 2067 PRs and 3565 reviews:

**14.23 ms cold, then 2.97–3.17 ms** — i.e. more than half of a
pok-auctions `writeCensus` and effectively all of a small project's, paid **20
times** in one census (~60 ms of the 92 ms).

## 5. Read-only opens, and the web server's connection lifetime

**Nothing opens read-only. Nothing holds a connection. The `-wal` growth hazard
is real but not currently triggered.**

- `new Database(...)` appears once in application code: `src/store.ts:592`, with
  `{ create: true }` — never `readonly`, never `readwrite`. The only
  `readonly: true` anywhere in the repo is a test assertion,
  `src/store.test.ts:606`, checking that a rejected too-new database still has
  its rows. Fixtures in the same file use `new Database(path, { create: true })`.
- `Store.open` has two non-test callsites: `src/cli.ts:282` (one handle for the
  process, closed in `finally` at :367) and `web/src/server/with-store.ts:30`.
- **The web server opens and closes per request**, by design and with the reason
  written down (`with-store.ts:1-9`): *"A handle is opened and closed per request
  rather than held: a long-lived one outlives dev-server hot reloads, and its WAL
  sidecars outlive the process."* `runWeb` (`src/cli.ts:161-167`) deliberately
  does not open one either. Every server function in `board.ts`, `census.ts` and
  `settings.ts` goes through `withStore` — grep found no other route.
- **The web server is already a writer.** `runSync` (`board.ts:23`) commits a
  sync; `addProject`, `removeProject`, `purgeUntracked`, `setProjectActive`,
  `setPersonActive`, `renamePerson`, `mergePersons`, `splitAlias` all write
  (`settings.ts`). The drainer is not prq's first multi-process writer — it is
  the first *deliberately concurrent* one. Today's mutual exclusion is a habit
  ("you run one command at a time"), and clicking Sync in the browser while
  `prq census` runs in a terminal already breaks it.

What a held reader would cost, measured. 400 ~4 KB writes, each followed by a
PASSIVE checkpoint, on the copy:

| | WAL size after | last checkpoint result |
| --- | --- | --- |
| no long-lived reader | **24,752 bytes** (4 pages) | `busy:0, log:4, checkpointed:4` |
| one process holding an open read transaction | **6,793,912 bytes** (1649 pages) | `busy:0, log:1649, **checkpointed:0**` |
| after that reader committed | 0 bytes | truncated |

**274× WAL amplification, and every checkpoint a no-op.** Exactly what SQLite
documents:

> A checkpoint is only able to run to completion, and reset the WAL file, if
> there are no other database connections using the WAL file. … if a database
> has many concurrent overlapping readers and there is always at least one
> active reader, then no checkpoints will be able to complete and hence the WAL
> file will grow without bound. This scenario can be avoided by ensuring that
> there are "reader gaps".
> — [Avoiding Excessively Large WAL Files](https://sqlite.org/wal.html)

Note the trap in the measurement: the reader only had to run **one** `SELECT`
inside a transaction to pin the WAL for the whole run. A drainer holding a
connection for its lifetime is fine; a drainer holding a *transaction* is not.
`wal_autocheckpoint` is 1000 pages (~4 MB) and did not save it.

Would `readonly: true` help a future reader? Partly, and with a sharp edge:

| Copy state | `new Database(path, { readonly: true })` |
| --- | --- |
| `-wal` and `-shm` present | opens, reads 2067 rows; write → `SQLITE_READONLY` errno 8; `wal_checkpoint(TRUNCATE)` → `SQLITE_READONLY` errno 8 |
| sidecars absent (after a TRUNCATE checkpoint + copy of the main file alone) | **fails to open**: `SQLITE_CANTOPEN`, errno 14 |

> Beginning with version 3.22.0 (2018-01-22), a read-only WAL-mode database file
> can be opened if the `-shm` and `-wal` files already exist or those files can
> be created or the database is immutable.
> — [WAL, Read-Only Databases](https://sqlite.org/wal.html)

A read-only handle is genuinely attractive for the web reader — it *cannot* take
the write lock and *cannot* run the TRUNCATE checkpoint that §3 shows stalling
page loads for a second. But it only opens when the sidecars are already there,
which on macOS they are (Apple builds SQLite with persistent WAL, so
`-wal`/`-shm` survive close —
[Bun docs, WAL sidecar cleanup](https://bun.com/docs/runtime/sqlite)) and on
Linux they are not.

## 6. A queue table under the same contention

**`BEGIN IMMEDIATE` is required. Demonstrated, both directions.**

A `queue (id, payload, claimed_by, done)` table on the copy, 200 items, three
worker processes released simultaneously, each looping
`SELECT … WHERE claimed_by IS NULL ORDER BY id LIMIT 1` → 1 ms of "work" →
`UPDATE … SET claimed_by`. Every claim is also appended to a `claim_log`, so a
double claim is a fact in a table rather than an inference. All three workers had
`busy_timeout = 5000`.

| Mode | Claims logged | Distinct ids | **Ids claimed twice or more** | Exceptions | Split (w1/w2/w3) |
| --- | --- | --- | --- | --- | --- |
| **naked** — `SELECT` then `UPDATE`, no transaction | 597 | 200 | **200 — every single one** | 0 | 200/198/199 |
| **deferred** — `BEGIN`, what `db.transaction()` emits | 200 | 200 | **0** | **408** | 12/91/97 |
| **immediate** — `BEGIN IMMEDIATE` | 200 | 200 | **0** | **0** | 54/107/39 |

The naked run is total loss of exclusivity: ids 1–5 were each claimed by all
three workers, and so were the other 195. Two drainers would fetch every queued
request three times — precisely the bombardment this map exists to prevent.

Plain `BEGIN` **is** safe, and it is worth being precise about why: the `SELECT`
establishes a read snapshot, and any commit by another connection invalidates it,
so the `UPDATE` cannot land on stale information. That safety is snapshot-wide,
not row-wise, which is also its problem — an unrelated write invalidates the
claim just as surely as a competing one. 408 exceptions for 200 successful
claims, `SQLITE_BUSY_SNAPSHOT` (517) and `SQLITE_BUSY` (5), and a badly skewed
distribution: worker 1 got 12 items out of 200.

Under real throughput the gap widens. 2000 items, three workers, two
transactions per item (claim, then a separate `done` transaction as a real
drainer would), no artificial delay:

| Mode | Wall | Exceptions | Claims per worker | Aggregate |
| --- | --- | --- | --- | --- |
| **immediate** | 160 ms | **0** | 651 / 687 / 662 | ~25,000 tx/s, WAL back to 0 |
| **deferred** | 143 ms | **5025** | 798 / 609 / 593 | ~28,000 tx/s |

Both finish. Deferred throws **2.5 exceptions per successful claim**, none of
which the busy handler can absorb (§2), so the drainer needs an application-level
retry loop whose noise would bury every real error. `IMMEDIATE` throws none, and
splits the work evenly.

Throughput is not a constraint either way: ~25,000 small transactions per second
across three processes, with the WAL fully checkpointed at the end. A queue
paced to a forge's rate limit will never approach it.

## What this means for the queue design

1. **Set `busy_timeout` deliberately, per process, and small.** It is 0 on every
   fresh connection and `Store.open` is the only thing that sets it. A drainer
   that opens the store any other way inherits no retry at all. And because
   `bun:sqlite` is synchronous, a large timeout is a *stall*, not a wait — the
   current 5000 means a drainer can freeze for five seconds mid-drain. Given
   that the longest legitimate write measured is 14 ms, the correct value is tens
   or low hundreds of milliseconds, not 5000, plus an explicit retry the code can
   see.

2. **Claim with `BEGIN IMMEDIATE`, always.** `db.transaction(fn)()` emits plain
   `BEGIN`; the drainer must call `.immediate()`. It is one word and it converts
   5025 unretryable exceptions into zero. Any read-then-write transaction —
   claiming, completing, advancing a watermark, `census_run` bookkeeping — needs
   it, because `SQLITE_BUSY_SNAPSHOT` is immune to `busy_timeout` at any value.

3. **Transaction granularity is not a design constraint.** Do not split
   `writeCensus` for concurrency's sake. It holds the write lock ~6 ms warm,
   14 ms cold, and a whole 20-project census is 92 ms of lock in total. An
   incremental census writing a merging delta will be smaller still. Splitting it
   would trade a real atomicity guarantee (§3) for a latency problem that does
   not exist.

4. **Fix `Store.close()` before adding a second writer.** This is the only
   measured cross-process stall in the system: `wal_checkpoint(TRUNCATE)` blocked
   **1197.6 ms** against a held write lock and turned a 22 ms page load into a
   1030 ms one. It is already reachable today (browser Sync button vs. terminal
   `prq census`); a background drainer makes it routine. Bun's own source
   prescribes the fix — zero the busy timeout around the checkpoint, so TRUNCATE
   degrades to passive immediately (measured: 0 ms) and the existing
   `catch {}`'s "costs tidiness, not data" reasoning becomes true again.

5. **The drainer may hold a connection; it must not hold a transaction.** One
   held read snapshot turned 24 KB of WAL into 6.8 MB and made every checkpoint a
   no-op. A drainer that keeps a connection open for its lifetime is fine and
   avoids re-running `Store.open`'s pragmas; a drainer that keeps a read
   transaction open between polls is a slow leak on a 0600 file in the user's
   home directory. "Reader gaps" are a design requirement, not a tuning tip.

6. **Readers are already safe from torn writes; do not build a defence.** WAL
   snapshot isolation held across 2700 reads spanning a 1231 ms replace that
   changed the row count. No advisory lock, no double-buffered table, no
   "generation" column is needed for the census a page load reads. If a
   read-only handle is wanted for the web server — and §3 argues for it, since a
   read-only connection *cannot* run the stalling checkpoint — it must tolerate
   `SQLITE_CANTOPEN` when the sidecars are absent, which is the non-macOS case.

7. **The census's real cost is not the write lock, it is the global recompute.**
   `DELETE FROM contributor` + `RECOMPUTE_CONTRIBUTORS` is ~3 ms warm over the
   whole corpus and is paid inside *every* per-project transaction — 20 times per
   census, ~60 ms of the 92 ms, and 9.53 ms for a project with a single PR.
   Belongs to [0028](../tickets/0028-incremental-census.md) rather than here, but
   an incremental census that writes a small delta per project will pay a
   full-corpus scan for each one unless the recompute is hoisted out of the
   per-project transaction or made incremental.

## What was not measured

- **`synchronous = FULL`.** Every duration is at Apple's `NORMAL` default, where
  a WAL commit does not fsync. On a build defaulting to `FULL` the census numbers
  would be larger by an fsync per commit.
- **Linux.** WAL persistence differs (Bun statically links its own SQLite there,
  and the sidecars are removed on close), which changes the `readonly: true`
  answer in §5 and the sidecar lifecycle. Everything else is SQLite semantics and
  should carry over.
- **Three or more concurrent writers plus a reader**, i.e. drainer + TUI + web
  simultaneously. Three writers were measured (§6); a fourth reader was measured
  separately (§3); the combination was not.
- **Crash mid-transaction.** WAL recovery on a killed writer was not exercised;
  no `SQLITE_BUSY_RECOVERY` was ever observed.
- **A store much larger than 2067 PRs / 3565 reviews.** The recompute scan is
  linear in the corpus, so its ~3 ms will grow with history. At 10× the corpus it
  would dominate the per-project transaction outright.
- **`PRAGMA query_only`** as a cheaper alternative to a `readonly` handle for the
  web reader. Untested.

## Appendix: the harness

Four scripts, written to `/tmp/prq-0026-probe/`. They import the real `Store`
from an absolute repo path (a runtime-rooted specifier, since the harness lives
outside the repo) and never touch `.prq/`.

<details>
<summary><code>probe.ts</code> — defaults, contention, open-trace, torn-write, watchers, queue race</summary>

```ts
import { Database } from "bun:sqlite";

const REPO_ROOT = "/Users/ermanddurro/Code/Random/prq";
const [cmd, ...rest] = process.argv.slice(2);
const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
const err = (e: any) => ({ name: e.name, code: e.code, errno: e.errno, message: e.message });
const open = (path: string, busy?: string) => {
  const db = new Database(path, { create: true });
  if (busy !== undefined && busy !== "default") db.run(`PRAGMA busy_timeout = ${busy}`);
  return db;
};

switch (cmd) {
  case "defaults": {
    const [path] = rest;
    const db = new Database(path!, { create: true });
    const read = (p: string) => db.query(`PRAGMA ${p}`).get();
    out({ bun: Bun.version, revision: Bun.revision,
      sqlite: db.query("SELECT sqlite_version() AS v").get(),
      busy_timeout_default: read("busy_timeout"), journal_mode: read("journal_mode"),
      locking_mode: read("locking_mode"), synchronous: read("synchronous"),
      foreign_keys: read("foreign_keys"), wal_autocheckpoint: read("wal_autocheckpoint") });
    db.run("PRAGMA busy_timeout = 5000");
    out({ after_set: db.query("PRAGMA busy_timeout").get() });
    db.close();
    const db2 = new Database(path!, { create: true });
    out({ on_fresh_connection: db2.query("PRAGMA busy_timeout").get() });
    db2.close();
    break;
  }
  case "hold": {
    const [path, ms, mode] = rest;
    const db = open(path!, "5000");
    db.run(`BEGIN ${mode ?? "IMMEDIATE"}`);
    db.run("INSERT INTO probe (v) VALUES ('holder')");
    out({ event: "locked", at: Date.now() });
    Bun.sleepSync(Number(ms));
    db.run("COMMIT");
    out({ event: "committed", at: Date.now() });
    db.close();
    break;
  }
  case "write":
  case "read": {
    const [path, busy] = rest;
    const db = open(path!, busy);
    const effective = db.query("PRAGMA busy_timeout").get();
    const t0 = performance.now();
    try {
      const r = cmd === "write"
        ? db.run("INSERT INTO probe (v) VALUES ('contender')")
        : db.query("SELECT count(*) AS n FROM probe").get();
      out({ kind: cmd, busy_timeout: effective, outcome: "ok", rows: r, ms: +(performance.now() - t0).toFixed(1) });
    } catch (e) {
      out({ kind: cmd, busy_timeout: effective, outcome: "threw", ms: +(performance.now() - t0).toFixed(1), error: err(e) });
    }
    db.close();
    break;
  }
  // busy_timeout = 0 so every probe fails instantly; first and last failure
  // bracket the write-lock hold as seen from outside.
  case "probe-lock": {
    const [path, durationMs] = rest;
    const db = open(path!, "0");
    const stop = Date.now() + Number(durationMs);
    let firstBusy: number | null = null, lastBusy = 0, busyCount = 0, okCount = 0, code;
    while (Date.now() < stop) {
      try { db.run("INSERT INTO probe (v) VALUES ('lockprobe')"); okCount++; }
      catch (e) {
        busyCount++; code = err(e).code;
        const now = performance.now();
        if (firstBusy === null) firstBusy = now;
        lastBusy = now;
      }
    }
    out({ kind: "probe-lock", busyCount, okCount, code,
      busyWindowMs: firstBusy === null ? 0 : +(lastBusy - firstBusy).toFixed(1) });
    db.close();
    break;
  }
  case "census-write": {
    const [path, provider, repo, reps] = rest;
    const { Store } = await import(`${REPO_ROOT}/src/store.ts`);
    const store = await Store.open(path!);
    const prs = store.censusPrs({ provider, repo });
    const reviews = store.censusReviews({ provider, repo });
    const census = { provider, repo, prs, reviews, reviewPrecision: "exact", failed: null, truncated: false };
    const runs: number[] = [];
    for (let i = 0; i < Number(reps ?? 5); i++) {
      const t0 = performance.now();
      store.writeCensus(census, new Date());
      runs.push(+(performance.now() - t0).toFixed(2));
    }
    out({ kind: "census-write", provider, repo, prs: prs.length, reviews: reviews.length, runs });
    store.close();
    break;
  }
  case "census-write-once": {
    const [path, provider, repo, goFile] = rest;
    const { Store } = await import(`${REPO_ROOT}/src/store.ts`);
    const store = await Store.open(path!);
    const prs = store.censusPrs({ provider, repo });
    const reviews = store.censusReviews({ provider, repo });
    out({ event: "ready", prs: prs.length, reviews: reviews.length });
    while (!(await Bun.file(goFile!).exists())) Bun.sleepSync(2);
    const t0 = performance.now();
    store.writeCensus({ provider, repo, prs, reviews, reviewPrecision: "exact", failed: null, truncated: false }, new Date());
    out({ event: "written", ms: +(performance.now() - t0).toFixed(2) });
    store.close();
    break;
  }
  // writeCensus's statement sequence with a stall between the DELETEs and the
  // INSERTs; `keep` writes back a prefix so the committed count differs.
  case "torn-write": {
    const [path, provider, repo, stallMs, mode, keep] = rest;
    const db = open(path!, "5000");
    const prs = db.query("SELECT * FROM census_pr WHERE provider = ? AND repo = ?").all(provider!, repo!) as any[];
    const revs = db.query("SELECT * FROM census_review WHERE provider = ? AND repo = ?").all(provider!, repo!) as any[];
    const insPr = db.query("INSERT INTO census_pr (provider, repo, number, state, draft, title, url, author, created_at, updated_at, merged_at, closed_at, additions, deletions, files, merged_by) VALUES ($provider, $repo, $number, $state, $draft, $title, $url, $author, $created_at, $updated_at, $merged_at, $closed_at, $additions, $deletions, $files, $merged_by)");
    const insRev = db.query("INSERT INTO census_review (provider, repo, number, reviewer, act, at) VALUES ($provider, $repo, $number, $reviewer, $act, $at)");
    const bind = (row: any) => Object.fromEntries(Object.entries(row).map(([k, v]) => [`$${k}`, v]));
    const tx = db.transaction(() => {
      db.query("DELETE FROM census_pr WHERE provider = ? AND repo = ?").run(provider!, repo!);
      db.query("DELETE FROM census_review WHERE provider = ? AND repo = ?").run(provider!, repo!);
      db.run("DELETE FROM contributor");
      out({ event: "deleted", at: Date.now() });
      Bun.sleepSync(Number(stallMs));
      const back = keep === undefined ? prs : prs.slice(0, Number(keep));
      for (const row of back) insPr.run(bind(row));
      for (const row of revs) insRev.run(bind(row));
      out({ event: "reinserted", prs: back.length });
    });
    const t0 = performance.now();
    if (mode === "immediate") tx.immediate(); else tx();
    out({ event: "committed", ms: +(performance.now() - t0).toFixed(1) });
    db.close();
    break;
  }
  case "open-trace": {
    const [path, busy] = rest;
    const steps: unknown[] = [];
    const db = new Database(path!, { create: true });
    const timed = (step: string, fn: () => void) => {
      const t0 = performance.now();
      try { fn(); steps.push({ step, ms: +(performance.now() - t0).toFixed(1) }); }
      catch (e) { steps.push({ step, ms: +(performance.now() - t0).toFixed(1), error: err(e) }); }
    };
    timed(`busy_timeout=${busy}`, () => db.run(`PRAGMA busy_timeout = ${busy}`));
    timed("journal_mode=WAL", () => db.run("PRAGMA journal_mode = WAL"));
    timed("foreign_keys=ON", () => db.run("PRAGMA foreign_keys = ON"));
    timed("secure_delete=ON", () => db.run("PRAGMA secure_delete = ON"));
    timed("count sqlite_master", () => void db.query("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='sync'").get());
    timed("PRAGMA user_version", () => void db.query("PRAGMA user_version").get());
    timed("CREATE TABLE IF NOT EXISTS census_pr", () => db.run("CREATE TABLE IF NOT EXISTS census_pr (provider TEXT NOT NULL, repo TEXT NOT NULL, number INTEGER NOT NULL)"));
    timed("CREATE INDEX IF NOT EXISTS", () => db.run("CREATE INDEX IF NOT EXISTS census_pr_repo ON census_pr (provider, repo)"));
    timed("SELECT census_pr", () => void db.query("SELECT count(*) AS n FROM census_pr").get());
    timed("wal_checkpoint(TRUNCATE)", () => db.run("PRAGMA wal_checkpoint(TRUNCATE)"));
    db.close();
    out({ kind: "open-trace", busy, steps });
    break;
  }
  // A page load, over and over: fresh connection per read, as withStore does.
  case "census-watch": {
    const [path, provider, repo, durationMs] = rest;
    const stop = Date.now() + Number(durationMs);
    const counts = new Map<string, number>();
    let reads = 0, maxReadMs = 0;
    const errors: unknown[] = [];
    while (Date.now() < stop) {
      const t0 = performance.now();
      try {
        const db = new Database(path!, { create: true });
        db.run("PRAGMA busy_timeout = 5000");
        const row = db.query("SELECT (SELECT count(*) FROM census_pr WHERE provider=? AND repo=?) AS prs, (SELECT count(*) FROM census_review WHERE provider=? AND repo=?) AS revs, (SELECT count(*) FROM contributor) AS contribs").get(provider!, repo!, provider!, repo!) as any;
        db.close();
        const key = `${row.prs}/${row.revs}/${row.contribs}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        reads++;
        maxReadMs = Math.max(maxReadMs, performance.now() - t0);
      } catch (e) { errors.push(err(e)); }
    }
    out({ kind: "census-watch", reads, distinct: [...counts.entries()], errors, maxReadMs: +maxReadMs.toFixed(1) });
    break;
  }
  // The same poll through the real Store, so it pays Store.open's pragmas and
  // close's wal_checkpoint(TRUNCATE) — literally what withStore does.
  case "store-watch": {
    const [path, provider, repo, durationMs] = rest;
    const { Store } = await import(`${REPO_ROOT}/src/store.ts`);
    const stop = Date.now() + Number(durationMs);
    const counts = new Map<string, number>();
    let reads = 0, maxMs = 0;
    const errors: unknown[] = [];
    while (Date.now() < stop) {
      const t0 = performance.now();
      try {
        const store = await Store.open(path!);
        const key = `${store.censusPrs({ provider, repo }).length}/${store.censusReviews({ provider, repo }).length}/${store.contributors().length}`;
        store.close();
        counts.set(key, (counts.get(key) ?? 0) + 1);
        reads++;
        maxMs = Math.max(maxMs, performance.now() - t0);
      } catch (e) { errors.push(err(e)); }
    }
    out({ kind: "store-watch", reads, distinct: [...counts.entries()], errors, maxMs: +maxMs.toFixed(1) });
    break;
  }
  case "queue-setup": {
    const [path, n] = rest;
    const db = open(path!, "5000");
    db.run("DROP TABLE IF EXISTS queue");
    db.run("CREATE TABLE queue (id INTEGER PRIMARY KEY, payload TEXT NOT NULL, claimed_by TEXT, done INTEGER NOT NULL DEFAULT 0)");
    const ins = db.query("INSERT INTO queue (id, payload) VALUES (?, ?)");
    db.transaction(() => { for (let i = 1; i <= Number(n ?? 200); i++) ins.run(i, `job-${i}`); })();
    db.run("DROP TABLE IF EXISTS claim_log");
    db.run("CREATE TABLE claim_log (worker TEXT NOT NULL, id INTEGER NOT NULL, at INTEGER NOT NULL)");
    out({ kind: "queue-setup", jobs: db.query("SELECT count(*) AS n FROM queue").get() });
    db.close();
    break;
  }
  // Two of these racing is the drainer question.
  //   naked     — SELECT then UPDATE, no transaction
  //   deferred  — BEGIN, what db.transaction() emits
  //   immediate — BEGIN IMMEDIATE
  case "queue-claim": {
    const [path, mode, worker, goFile] = rest;
    const db = open(path!, "5000");
    const pick = db.query<{ id: number }, []>("SELECT id FROM queue WHERE claimed_by IS NULL ORDER BY id LIMIT 1");
    const take = db.query("UPDATE queue SET claimed_by = ? WHERE id = ?");
    const log = db.query("INSERT INTO claim_log (worker, id, at) VALUES (?, ?, ?)");
    const claimBody = () => {
      const row = pick.get();
      if (row === null) return null;
      Bun.sleepSync(1); // stands in for the work between choosing and taking
      take.run(worker!, row.id);
      log.run(worker!, row.id, Date.now());
      return row.id;
    };
    const tx = db.transaction(claimBody);
    const claim = mode === "immediate" ? () => tx.immediate() : mode === "naked" ? claimBody : () => tx();
    while (!(await Bun.file(goFile!).exists())) Bun.sleepSync(1);
    let claimed = 0, busy = 0, lastError = null;
    for (;;) {
      try { if (claim() === null) break; claimed++; }
      catch (e) { busy++; lastError = err(e); if (busy > 500) break; }
    }
    out({ kind: "queue-claim", mode, worker, claimed, busy, lastError });
    db.close();
    break;
  }
  case "queue-report": {
    const [path] = rest;
    const db = open(path!, "5000");
    out({ kind: "queue-report",
      total: db.query("SELECT count(*) AS n FROM queue").get(),
      unclaimed: db.query("SELECT count(*) AS n FROM queue WHERE claimed_by IS NULL").get(),
      logRows: db.query("SELECT count(*) AS n FROM claim_log").get(),
      distinctIdsLogged: db.query("SELECT count(DISTINCT id) AS n FROM claim_log").get(),
      doubleClaimed: db.query("SELECT count(*) AS n FROM (SELECT id FROM claim_log GROUP BY id HAVING count(*) > 1)").get(),
      examples: db.query("SELECT id, group_concat(worker) AS workers FROM claim_log GROUP BY id HAVING count(*) > 1 LIMIT 5").all(),
      byWorker: db.query("SELECT worker, count(*) AS n FROM claim_log GROUP BY worker").all() });
    db.close();
    break;
  }
}
```

</details>

<details>
<summary><code>misc.ts</code> — snapshot race, writer-under-reader, readonly, whole census</summary>

```ts
import { Database } from "bun:sqlite";

const [cmd, path, ...rest] = process.argv.slice(2);
const out = (o: unknown) => process.stdout.write(JSON.stringify(o) + "\n");
const err = (e: any) => ({ name: e.name, code: e.code, errno: e.errno, message: e.message });

if (cmd === "snapshot-race") {
  // BEGIN → SELECT → someone else commits → INSERT. A busy_timeout that is not
  // honoured shows up as a ~0 ms failure.
  const [busy, goFile] = rest;
  const db = new Database(path!, { create: true });
  db.run(`PRAGMA busy_timeout = ${busy}`);
  db.run("BEGIN");
  db.query("SELECT count(*) AS n FROM probe").get();
  out({ event: "snapshot-taken" });
  while (!Bun.file(goFile!).size) Bun.sleepSync(2);
  Bun.sleepSync(50);
  const t0 = performance.now();
  try {
    db.run("INSERT INTO probe (v) VALUES ('after-snapshot')");
    out({ outcome: "ok", ms: +(performance.now() - t0).toFixed(1) });
    db.run("COMMIT");
  } catch (e) {
    out({ outcome: "threw", ms: +(performance.now() - t0).toFixed(1), error: err(e) });
    db.run("ROLLBACK");
  }
  db.close();
} else if (cmd === "commit-once") {
  const [goFile] = rest;
  const db = new Database(path!, { create: true });
  db.run("PRAGMA busy_timeout = 5000");
  db.run("INSERT INTO probe (v) VALUES ('interloper')");
  out({ event: "interloped" });
  Bun.write(goFile!, "go");
  db.close();
} else if (cmd === "write-under-reader") {
  const db = new Database(path!, { create: true });
  db.run("PRAGMA busy_timeout = 0");
  const t0 = performance.now();
  try { db.run("INSERT INTO probe (v) VALUES ('under-reader')"); out({ outcome: "ok", ms: +(performance.now() - t0).toFixed(1) }); }
  catch (e) { out({ outcome: "threw", ms: +(performance.now() - t0).toFixed(1), error: err(e) }); }
  db.close();
} else if (cmd === "readonly") {
  const results: unknown[] = [];
  for (const opts of [{ readonly: true }, { readonly: true, create: false }]) {
    try {
      const db = new Database(path!, opts);
      const row = db.query("SELECT count(*) AS n FROM census_pr").get();
      let writeError = null, checkpointError = null;
      try { db.run("INSERT INTO probe (v) VALUES ('ro')"); } catch (e) { writeError = err(e); }
      try { db.run("PRAGMA wal_checkpoint(TRUNCATE)"); } catch (e) { checkpointError = err(e); }
      results.push({ opts, opened: true, read: row, writeError, checkpointError });
      db.close();
    } catch (e) { results.push({ opts, opened: false, error: err(e) }); }
  }
  out({ kind: "readonly", results });
} else if (cmd === "census-all") {
  const { Store } = await import("/Users/ermanddurro/Code/Random/prq/src/store.ts");
  const store = await Store.open(path!);
  const rows: any[] = [];
  for (const run of store.censusRuns()) {
    const prs = store.censusPrs({ provider: run.provider, repo: run.repo });
    const reviews = store.censusReviews({ provider: run.provider, repo: run.repo });
    const t0 = performance.now();
    store.writeCensus({ provider: run.provider, repo: run.repo, prs, reviews, reviewPrecision: "exact", failed: null, truncated: false }, new Date());
    rows.push({ repo: `${run.provider}:${run.repo}`, prs: prs.length, reviews: reviews.length, ms: +(performance.now() - t0).toFixed(2) });
  }
  out({ kind: "census-all", projects: rows.length,
    totalMs: +rows.reduce((a, r) => a + r.ms, 0).toFixed(1),
    maxMs: Math.max(...rows.map((r) => r.ms)),
    rows: rows.sort((a, b) => b.ms - a.ms).slice(0, 6) });
  store.close();
}
```

</details>

<details>
<summary><code>longreader.ts</code>, <code>churn.ts</code>, <code>throughput.ts</code>, <code>recompute.ts</code></summary>

```ts
// longreader.ts — holds a read snapshot. One SELECT inside a transaction is enough.
import { Database } from "bun:sqlite";
const [path, ms] = process.argv.slice(2);
const db = new Database(path!, { create: true });
db.run("PRAGMA busy_timeout = 5000");
db.run("BEGIN");
console.log(JSON.stringify({ event: "snapshot", n: db.query("SELECT count(*) AS n FROM census_pr").get() }));
Bun.sleepSync(Number(ms));
db.run("COMMIT");
console.log(JSON.stringify({ event: "released" }));
db.close();
```

```ts
// churn.ts — N ~4KB writes, each followed by a PASSIVE checkpoint. Reports WAL size.
import { Database } from "bun:sqlite";
import { statSync } from "node:fs";
const [path, n] = process.argv.slice(2);
const db = new Database(path!, { create: true });
db.run("PRAGMA busy_timeout = 5000");
const ins = db.query("INSERT INTO probe (v) VALUES (?)");
for (let i = 0; i < Number(n); i++) {
  ins.run("x".repeat(4096));
  db.run("PRAGMA wal_checkpoint(PASSIVE)");
}
console.log(JSON.stringify({
  walBytes: statSync(`${path}-wal`).size,
  autocheckpointPages: db.query("PRAGMA wal_autocheckpoint").get(),
  checkpointResult: db.query("PRAGMA wal_checkpoint(PASSIVE)").get(),
}));
db.close();
```

```ts
// throughput.ts — claim + complete as two separate transactions, no artificial delay.
import { Database } from "bun:sqlite";
const [path, mode, worker, goFile] = process.argv.slice(2);
const db = new Database(path!, { create: true });
db.run("PRAGMA busy_timeout = 5000");
const pick = db.query<{ id: number }, []>("SELECT id FROM queue WHERE claimed_by IS NULL ORDER BY id LIMIT 1");
const take = db.query("UPDATE queue SET claimed_by = ? WHERE id = ?");
const done = db.query("UPDATE queue SET done = 1 WHERE id = ?");
const tx = db.transaction(() => {
  const row = pick.get();
  if (row === null) return null;
  take.run(worker!, row.id);
  return row.id;
});
const claim = mode === "immediate" ? () => tx.immediate() : () => tx();
const finish = db.transaction((id: number) => done.run(id));
while (!Bun.file(goFile!).size) Bun.sleepSync(1);
const t0 = performance.now();
let claimed = 0, busy = 0;
for (;;) {
  try {
    const id = claim();
    if (id === null) break;
    finish.immediate(id);
    claimed++;
  } catch { busy++; if (busy > 5000) break; }
}
const ms = performance.now() - t0;
console.log(JSON.stringify({ worker, mode, claimed, busy, ms: +ms.toFixed(1), txPerSec: +((claimed * 2) / (ms / 1000)).toFixed(0) }));
db.close();
```

```ts
// recompute.ts — the global contributor recompute, alone, lifted from src/store.ts.
import { Database } from "bun:sqlite";
const db = new Database(process.argv[2]!, { create: true });
db.run("PRAGMA busy_timeout = 5000");
const src = await Bun.file("/Users/ermanddurro/Code/Random/prq/src/store.ts").text();
const recompute = src.split("const RECOMPUTE_CONTRIBUTORS = `")[1]!.split("`")[0]!;
const times: number[] = [];
for (let i = 0; i < 7; i++) {
  const t0 = performance.now();
  db.transaction(() => { db.run("DELETE FROM contributor"); db.run(recompute); })();
  times.push(+(performance.now() - t0).toFixed(2));
}
console.log(JSON.stringify({ recomputeOnlyMs: times }));
db.close();
```

</details>
