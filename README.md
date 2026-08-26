# prq

A terminal dashboard for the pull and merge requests that concern you, across a
saved list of GitHub and GitLab projects — grouped by what you should do next, and
able to tell you what changed since you last looked.

## Setup

```bash
bun install
bun src/cli.ts init                                  # writes a config
bun src/cli.ts projects add github owner/repo
bun src/cli.ts projects add gitlab group/subgroup/project
bun src/cli.ts projects list
```

**Projects live in the database, not the config file.** They are the thing you
edit while the tool is running, so they are managed with `prq projects` or on the
Settings page in `prq web`, and adding one takes effect immediately.

`~/.config/prq/config.yaml` is now only this:

```yaml
# Optional. Omit for ~/.local/state/prq/state.db.
# MUST be absolute if you install prq on your PATH — a relative path resolves
# against the directory you run it from, so a global command would silently create
# a fresh empty database wherever you happen to be.
statePath: /abs/path/to/prq/.prq/state.db
```

An older config that still lists `github:`, `gitlab:` or `people:` is imported
**once**, into a fresh database, and ignored afterwards — with a notice saying so
on every run until you delete those keys. Seeding is recorded rather than inferred
from an empty table: otherwise deleting your last project would resurrect the
whole file on the next launch.

Provider is declared, never inferred from the path — `gitlab-org/gitlab` is two
segments, exactly like a GitHub repo, so depth carries no information.

Authentication is per provider and discovered, not configured: `gh auth login` or
`GITHUB_TOKEN`, and `glab auth login` or `GITLAB_TOKEN`. Each provider reports its
own absence, and one missing credential does not stop the other.

`glab auth login` may store either a long-lived personal access token or an OAuth
one that lasts two hours. `glab` refreshes OAuth tokens on its own API calls but
not when its stored config is merely read, so the token is checked for staleness
and refreshed through `glab` before a scan uses it. Without that, a sync more than
two hours after your last `glab` command failed with a bare `401`.

## Installing

```bash
bun link        # puts `prq` on your PATH
bun unlink      # removes it
```

That symlinks `prq` into bun's global bin directory, pointing at the source. Edits
take effect immediately, with no rebuild — and it is the *faster* option, which is
not the obvious answer. Measured on an M4 Pro, five runs each:

| | startup | size |
| --- | --- | --- |
| `bun src/cli.ts` (linked) | 0.12s | — |
| `bun run build` binary | 0.29s, 1.72s cold | 73 MB |

The standalone binary pays 2.4x the startup to page in 73 MB, and needs rebuilding
after every change. Its one advantage is needing no bun at runtime:

```bash
bun run build            # -> dist/prq, a self-contained binary
cp dist/prq ~/.local/bin # for a machine without bun
```

Because the link points into this checkout, moving or deleting the directory
breaks the command — run `bun link` again from the new location. Whichever you use,
`prq --help` prints the config and state paths actually in force, which is the way
to check what a global install is really reading.

After `bun unlink` your shell may still run the old path from its command hash, so
`prq` appears to survive removal. `hash -r` clears it.

## Running

```bash
prq              # open the dashboard in the terminal
prq web          # open the same board in a browser
prq sync         # sync now, then report what changed
prq census       # read what moved since the last census
```

Without installing, the same from inside the checkout:

```bash
bun start        # open the dashboard
bun run web      # open the browser dashboard
bun run sync     # sync now, from the shell
bun run census   # census now
```

**Nothing has to be started first.** There is no daemon, no worker and no service:
every command opens the database, does its work and exits. `prq web` runs a local
dev server for as long as you leave it open, and that is the only long-lived
process there is. If you want history to stay fresh on its own, that is a
`crontab` line and nothing else — see
[Pacing, and the queue behind it](#pacing-and-the-queue-behind-it).

**Launch never touches the network.** It reads the last synced state and paints
instantly. Syncing is always something you ask for — press `S` in the dashboard,
or run `prq sync`. That is the whole point: you own the baseline, so a
refresh you did not ask for cannot destroy the diff of what changed.

On a first run the store is empty, so the dashboard has nothing to show until you
sync once, and the project and people pages have nothing until you census once.

### Keys

| Key | Does |
| --- | --- |
| `j` / `k` | move |
| `o` | open in the browser |
| `y` | copy the URL |
| `S` | sync — press again to cancel |
| `c` | show only what changed in the last sync |
| `s` | focus the stack under the cursor, or leave it |
| `g` | drop the bucket grouping |
| `/` | filter by repo, title, author or number |
| `?` | help |
| `q` | quit |

### Reading the header

```
ermand · 29 PRs · 5 repos · 2h ago · 13 changed · 5 gone
```

- **`2h ago`** — the age of the last sync. If it says two hours, you are looking
  at two-hour-old data. Press `S`.
- **`13 changed`** — PRs that moved, and that have a row you can see. `c` narrows
  to exactly these.
- **`5 gone`** — PRs that left the set, merged or closed. Counted separately
  because they have no row to show, so `c` cannot narrow to them.
- **`baseline set`** — a first sync. Nothing was comparable, so nothing is
  reported. The next sync will report properly.
- **`INCOMPLETE — not committed`** — one half of the scan failed. The result is
  shown but deliberately not stored, so the baseline survives untouched.

## In the browser

```bash
prq web                       # http://localhost:4177, opens a browser
prq web --port 8080           # somewhere else
prq web --no-open             # do not launch a browser
prq web --state /tmp/scratch.db
```

Same store, same buckets, same rules — `domain.ts` owns the bucket logic, so the
two front-ends cannot disagree about where a PR belongs. React and TanStack Start,
served from `127.0.0.1` only.

It is local by necessity, not modesty. Authentication comes from spawning `gh` and
`glab`, and the store is `bun:sqlite`; a hosted deployment has neither, so it
would need a rewritten transport, a hosted database, stored tokens and a login.

What the browser adds is space. Selecting a row opens a panel with the reviewers,
the stack, the base branch and head, whether your block is stale, and the full
change history for that row — all of it already in the store, none of it costing a
request. The grouping, the filter and the selected row live in the URL, so a
reload or a back button restores the view the terminal forgets on exit.

Each row has two targets that do not overlap. The body selects the row; the `↗`
at the right edge leaves for the forge, in a new tab. It is a real anchor, so
middle-click and cmd-click open a background tab and "copy link address" works.
A PR whose API link failed validation shows `✕` instead, rather than a control
that does nothing.

**Sync is still explicit.** A page load calls a read-only server function; it
never touches the network. The sync button is the only thing that does, and it is
the only write path in the app — every other outbound action is an anchor to the
forge, so read-only is structural rather than a matter of discipline.

Reloading is safe, and slightly better than the TUI: changes are persisted, so a
refresh re-reads the diff instead of losing it.

One caveat worth knowing. If a scan fails, nothing is committed — so those
failures exist only in the sync's reply, and the banner reporting them is cleared
by a reload. The CLI behaves the same way, having printed them once.

### Filters

The text box matches title, repo, author and number, so the pills next to it are
the three things it cannot express:

- **`changed`** — only rows that moved since the last sync. This is the TUI's
  `c`, and it was the one feature the board did not have.
- **`forge`** — taps through `gh`, then `gl`, then off.
- **`no drafts`**

All of them live in the URL alongside the grouping and the selection, so a
filtered board is a link you can send.

## The census

The board answers "what needs me now". It cannot answer "how many pull requests
does this project have" or "who works on it", and not by omission: the scan is
`is:open` and `involves:@me`, so it has never seen a merged pull request or one
belonging to somebody else.

The census is the other axis — every pull request in every configured project,
whatever its state and whoever opened it, kept durably. The first census of a
project reads all of it; every census after that reads only what moved:

```bash
prq census          # what moved since the last census
prq census --full   # re-read every project whole
```

Measured here across 34 tracked projects, 2486 pull requests and 3671 review
acts:

| | Requests | Points | Time on the forge | Wall | Pull requests read |
| --- | --- | --- | --- | --- | --- |
| Cold, nothing trusted yet | 44 | 42 | 124.8s | 3m39s | 2486 |
| Straight after | 34 | 32 | **19.9s** | **25.1s** | **4** |

On one 336-pull-request project alone: the first read took 19.7s over 4 requests,
the next took **0.68s in one request at one rate-limit point**, and a 26-day
catch-up in between took 9.5s for 170 pull requests and 564 review acts.

Note what barely moved: **42 points to 32**. Points were never the constraint — the
saving is in time spent on the forge, which is what the limit that actually bites
is measured in. Note also that the cold run is *slower* in wall time than it used
to be, which is deliberate; see
[Pacing, and the queue behind it](#pacing-and-the-queue-behind-it).

How it stays honest is worth knowing, because it decides when you need `--full`:

- An incremental read **merges**; only a full one **replaces**. A search for what
  moved was never asked about anything else, so it cannot tell a pull request
  that has been quiet from one that has been deleted. `--full` is the
  reconciliation pass that drops rows for pull requests that are gone — squashed
  history, a transferred repo, a deleted fork.
- The floor is set five minutes behind the previous read, so the boundary is
  deliberately re-read. A burst of comment-reviews coalesces into a single
  `updated_at`, leaving trailing acts up to six seconds past it, and a floor set
  exactly would skip them for ever. Re-reading is free of duplicates: a pull
  request's review acts are replaced wholesale each time it is read.
- A failed or truncated project keeps its rows, its age **and** its floor, and
  only the attempt is recorded — for the same reason a partial scan is never
  committed.
- **GitLab always walks whole**, and that is deliberate. Its merge-request
  connection is ordered by creation, so the only early stop available would miss
  edits to old merge requests and silently undercount reviews for ever. The sound
  version needs a live credential to verify.

It writes its own tables. A census never touches the board's rows, and a sync
never touches the census — one is fast, ego-scoped and destructive, the other is
slow, repo-wide and accumulative.

### When a forge says no

Every request to GitHub or GitLab goes through one path per provider, and every
failure that comes back is classified before anything is done about it. What
happens next depends only on which kind it is:

| | prq does |
| --- | --- |
| **Rate limited** | waits the interval the response stated, if that is 15s or less. Otherwise it says so and stops — it never sleeps on a number nobody sent |
| **Query too heavy** (a 502, or GitLab rejecting the complexity) | **halves the page** and asks again, down to 25. Waiting does not help: the identical query fails identically, and a smaller one succeeds |
| **Credential dead** | stops. Retrying a dead token cannot work, and on GitLab it is billed to a per-IP bucket shared with your other tools |
| **Network failure** | backs off 500ms, doubling, three attempts |
| **Bad query** | stops. No amount of retrying fixes a question the forge refuses |
| **Ctrl-C** | stops immediately, including out of a wait |

`prq sync` and `prq census` print every failed attempt as it happens — the class,
the attempt number, and any `retry-after` — because a silent pause is
indistinguishable from a hang. Stopping early is cheap: the census is
incremental, so the next run picks up from the same place.

### Pacing, and the queue behind it

prq holds itself to **half** of a provider's documented allowance. GitHub's
binding limit is not the 5,000 points an hour — it is a secondary rule of 90
seconds of CPU per 60 seconds of real time, 60 of them for GraphQL, and GitHub
states plainly that there is no way to check it. Measured here, the old
walk-everything census spent ~140s of forge time in 141s of wall: about **99% of
that allowance, continuously**, which is how this tool got throttled while its
points budget read 5000/5000.

So every request — queued, interactive, anything added later — passes a pacer that
will not spend more than 30 seconds of a provider's response time in any rolling
minute. It computes that from the request log, so there is no counter to drift. A
short burst never waits, because the window has to fill first; the tenth page of a
cold census does.

Measured on a cold read of three large projects: 43.8s of forge time, 28.7s of
waiting, a **60% duty cycle** — and one 26.4-second pause inserted at exactly the
point where the rolling minute crossed 30 seconds. That is why the cold census in
the table above takes 3m39s to spend 124.8s: the wall time is the price of not
being throttled, and it is paid once per project rather than on every run.

Work is queued so it survives being interrupted:

```bash
prq census   # queue every tracked project, then work through the queue
prq drain    # work through the queue and exit — what a schedule runs
prq queue    # what is outstanding, and how much of the minute has been spent
```

One job is one project's read, so the resume point is a project's watermark and no
cursor is ever stored. Jobs are claimed in a single transaction, so two drainers
can run at once and cannot take the same job — there is no lock file and no leader.
A job left claimed by a killed process becomes claimable again after fifteen
minutes; that timeout is the only cleanup there is. An empty queue costs one
query: nothing polls, nothing wakes on a timer.

Measured: a cold read of all 34 projects killed after 50 seconds and 20 requests
resumed on **23 further requests instead of 44**, and finished on exactly the same
row counts — nothing re-fetched, nothing doubled. `prq queue` shows what is
outstanding, including a job still held by the process that died and the pid that
held it.

To keep history fresh without thinking about it, run the census on a schedule.
`prq census` rather than `prq drain`, so a project whose job was dropped gets
queued again — and an absolute path, because cron's `PATH` will not find a
`bun link` shim:

```
# crontab: every hour, on the hour
0 * * * * /Users/you/.bun/bin/prq census >> ~/.local/state/prq/census.log 2>&1
```

There is no daemon to install and nothing to supervise, which is deliberate: a
long-lived process would need a lifecycle, a single-instance lock and a story for
laptop sleep, and it would buy nothing over a command that claims what it can and
exits. **The board is never synced in the background** — the diff you see is
against the last time *you* asked, and a background sync would move that baseline
underneath you.

### Projects

`/repos` lists every censused project with its totals, and one project opens a
page with time-to-merge (median **and** p90 — the median alone hides the tail),
merge rate, review coverage, self-merges, monthly throughput, and its authors and
reviewers ranked.

Removing a project **untracks** it and keeps its stored rows. Every census read
filters on tracked projects, so it disappears from every page at once — and adding
it back restores the history with no re-census, which matters because a census
takes minutes. Rows belonging to untracked projects are counted on the Settings
page and can be purged explicitly.

### Active and inactive

Both projects and people can be marked inactive, on the Settings page and the
roster respectively, or with `prq projects activate` / `deactivate`.

**Inactive means prq stops fetching it, and nothing else.** An inactive project
is skipped by `sync` and `census`; an inactive person drops off the roster. In
both cases the stored history keeps counting everywhere — project totals, review
coverage, every profile.

That is the whole design, and the alternative was tested and rejected: dropping
an inactive person's rows rewrote a project's history every time somebody left,
and dropping an archived project's rows deleted eleven pull requests Marin
really wrote. History is a record. Verified on this data: with
`kesh/kesh-back` inactive, the fetch list dropped it while its 329 stored rows
stayed readable and Marin's `13 / 13 / 5 / 3` did not move; with `dionverushi`
inactive, he still leads pok-auctions with 282 opened.

Three states, not two:

| | listed | fetched | history counts |
| --- | --- | --- | --- |
| active | yes | yes | yes |
| inactive | yes, dimmed | **no** | **yes** |
| removed | no | no | no |

Marking someone inactive **never** reverses itself. If they turn up in a later
census the mark survives and the row says `active recently` instead — a scheduled
job has no business overturning a decision you made. Bots stay a separate mark:
a bot is a permanent property of an account, inactive is a judgement, and the
roster counts them separately (`27 identities · 1 inactive hidden · 2 bots hidden`).

### People

`/people` is the roster, and a person opens a profile: what they wrote, per
project, and how they review — reviews given against reviews received.

Three things that page does deliberately.

**Names are yours to set.** A forge login is usually not a person's name —
`kaziu`, `bbregu141`, `maksimiliano.bajo`. Click a name on the roster to edit it
in place; it is stored and survives everything. The account chip stays visible
next to it, because once a row says "Marin Hysollari" the chip is the only thing
left that says which account the numbers came from. Clearing a name falls back to
the login rather than leaving a blank.

**One human, one profile.** The same person usually has an account per forge.
Where two rows share a name the roster offers **`same name — merge`** on the spot,
and a profile can link any account through `link an account`. `unlink` undoes
either, one account at a time.

Measured on this data: `ermand` and `ermandduro` were 659 and 156 pull requests
apart, and neither number was the truth. `mhysollari` and `marin.hysollari` were
`0/0/3` and `13/13/2`; merged, they are one person at `13/13/5` across 3 projects.

The merge affordance exists because of what actually happened here: both halves of
Marin Hysollari were *named by hand*, eighteen seconds apart, because linking them
was never offered at the moment the duplicate was obvious. prq never merges logins
by itself — the same name on two forges is often two people — so it asks.

**Bots are separated, not ranked.** `dependabot` has 126 pull requests and
`gemini-code-assist` has 549 review acts, which would place a dependency updater
and an AI reviewer above most of the staff. They are excluded by default and the
roster says how many it is hiding. Detection is by name, not by behaviour:
"reviews constantly and authors nothing" describes `gemini-code-assist`, and it
equally describes a tech lead.

### What these numbers are not

They are counts of pull requests, review acts and lines. One pull request is one
row whether it is a 4000-line generated migration or a one-line fix to a race
condition, and neither forge records a way to tell those apart. The profile page
says so above its own figures. Read it as a record of activity.

## The seven buckets

A PR sits in exactly one, resolved first-match-wins:

1. **Awaiting me** — a review is requested of you and you have not answered
2. **I blocked it, and it moved** — you requested changes and they have pushed
   since, so they are waiting on you and do not know it
3. **Mine, ready to land** — approved, nothing blocking
4. **Mine, needs work** — changes requested, checks failing, or conflicting
5. **Mine, waiting** — awaiting review, or checks still running
6. **I blocked it, unchanged** — still on them
7. **Ambient** — you approved, commented, or were only mentioned

## What it reports as a change

`joined`, `left`, `pushed-while-blocked`, `retargeted`, `review-requested`,
`verdict`, `checks`, `merge`, `ready`, `bucket`. A row shows only its most
significant change; all of them are stored.

Two are only possible because state is kept:

- **`retargeted`** — GitHub silently moves a PR's base branch when a stack rebases
  and marks it in no way at all. The only way to see it is to compare against a
  previous sync.
- **`left`** — the scan asks for open PRs, so a merged one simply stops appearing.
  Nothing in a single scan distinguishes "merged" from "never matched".

A bare push is deliberately *not* reported unless you are blocking the PR.
Dependency bots push constantly, and an unconditional push axis would report
nothing else.

## What the two providers can and cannot say

The row model carries the richer shape of the two, and each row records how well
its provider filled it — because **capability is per project, not per provider**. A
blocking review is reportable on a paid GitLab project and invisible on a free one,
inside a single scan.

| | GitHub | GitLab |
| --- | --- | --- |
| changes requested | always | paid tiers only |
| "I blocked it, and it moved" | exact, by comparing commits | approximate, by comparing timestamps; sometimes undecidable |
| stacks | one stack, counts merged layers | may belong to several; open layers only, shown `2/4~` |
| "someone mentioned me" | yes | **not expressible** — GitLab has no such filter |

A `~` after a stack position means the count is approximate. An undecidable
"blocked and moved" resolves *toward* action rather than away from it: it is better
to look twice than to leave someone waiting.

GitLab cannot filter by "mentions me" or "commented on it" in either of its APIs,
so its scan fetches the open MRs in your projects and filters locally. That is
affordable because the list is explicit and small.

## Other commands

```bash
prq census                                 # read what moved since the last census
prq census --full                          # re-read every project whole
prq drain                                  # work through the queue and exit
prq queue                                  # what is outstanding, and the last minute's pace
bun run census / drain / queue             # the same three from inside the checkout
prq projects list                          # what is tracked
prq projects add github owner/repo         # takes effect immediately
prq projects rm gitlab group/sub/project   # untracks; stored history survives
prq projects deactivate github owner/repo  # stop fetching; history still counts
prq projects activate github owner/repo    # resume
bun run scan owner/repo [owner/repo ...]   # headless, ad-hoc, ignores the store
bun run scan owner/repo --json             # raw
bun src/cli.ts --state ./other.db          # use a different store for one run
bun src/cli.ts --help                      # shows the paths actually in force
```

## Development

```bash
bun run check       # typecheck (both projects) + full test suite
bun run typecheck   # root tsconfig, then web/tsconfig
bun test
bun run build       # standalone binary at dist/prq
```

`bun run build` produces a ~73 MB self-contained executable; the size is
OpenTUI's native core, not the application.

### Layout

| Path | Holds |
| --- | --- |
| `src/domain.ts` | the state model, and the trust boundary every remote string crosses |
| `src/changes.ts` | pure diff between two syncs |
| `src/census.ts` | the census contract: history rows, identity, bots |
| `src/insights.ts` | every figure on the dashboards, pure and clock-injected |
| `src/tracking.ts` | config seeds the store once, then the store is the truth |
| `src/providers.ts` | the seam: one operation, two implementations |
| `src/query.ts` | the GraphQL for a GitHub scan and census |
| `src/github.ts` | GitHub — two searches unioned, plus the census walk |
| `src/gitlab.ts` | GitLab — one query, then a local involvement filter |
| `src/traffic.ts` | what every forge request said: the seam the request log hangs on |
| `src/throttle.ts` | what a failure *is*, and whether to wait, ask for less, or stop |
| `src/pace.ts` | the choke point: half a provider's minute, computed from the log |
| `src/queue.ts` | work outstanding, and the loop that claims and works through it |
| `src/store.ts` | SQLite state and census, baselines, migration, atomic commit |
| `src/render.ts` | rows, buckets and the status line, all pure |
| `src/tui.ts` | the OpenTUI dashboard |
| `src/cli.ts` | entry point, argument parsing, `prq web`, `census`, `drain`, `queue` |
| `web/` | the React dashboard: board, projects, people |
| `CONTEXT.md` | domain glossary — read this before changing the model |
| `.wayfinder/` | the design map: decisions made, and what is still open |

Several choices in the interface are explicitly provisional and marked as such in
`.wayfinder/tickets/`. Before changing behaviour, check whether a ticket already
frames the decision — `map.md` indexes them.

## Privacy

The state database holds private repository names, PR titles, author logins and
URLs. It is written `0600` inside a `0700` directory. `.gitignore` covers `*.db`,
the SQLite WAL sidecars and `.prq/`; if you point `statePath` somewhere else,
check that it is ignored there too.

It also holds a bounded log of every request prq made to a forge — status,
timing, rate-limit headers, and the first bytes of a failing body — so a throttle
can be diagnosed after the fact instead of being guessed at. Response headers are
allowlisted rather than copied, and the token is replaced in anything stored, but
the rows do name the queries prq ran and when.

The tool is **read-only against GitHub**. It never approves, comments, merges or
requests review — the browser link is how you act.
