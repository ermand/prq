#!/usr/bin/env bun
/**
 * Entry point.
 *
 * Launch reads the store and touches no network. Syncing is an explicit act — a
 * key in the TUI, or `prq sync` — so a diff can never be destroyed by a refresh
 * the driver did not ask for.
 *
 * Providers sync **independently**: each commits its own baseline, so one being
 * unreachable freezes only its own diff. Sync semantics are wayfinder ticket 0016,
 * still open; the launch behaviour and wording here are prototype choices.
 */

import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { configPath, EXAMPLE_CONFIG, loadConfig } from "./config";
import {
  narrowToMoved,
  oldestSync,
  performSync,
  PROVIDER_ORDER,
  readAll,
  reconcileAll,
  viewersOf,
} from "./engine";
import { DUTY_BUDGET_MS, WINDOW_MS } from "./pace";
import { drain, enqueueCensus } from "./queue";
import { resolveStorePath, Store, storePath } from "./store";
import { relativeAge } from "./render";
import { observeTraffic, type TrafficSink } from "./traffic";
import { openTracking } from "./tracking";
import { runApp } from "./tui";

export function parseArgs(argv: string[]): {
  command: string | undefined;
  /** Every positional, including the subcommand — `projects add x` needs them. */
  positional: string[];
  statePath: string | undefined;
  port: number | undefined;
  open: boolean;
  /**
   * `prq census --rebuild`: re-read every project whole, payloads and all.
   * The escape hatch for a history you distrust, not the routine pass.
   */
  rebuild: boolean;
  /**
   * `prq census --reconcile`: index each project first and drop what has gone.
   * Cheap, because an index page carries numbers rather than payloads.
   */
  reconcile: boolean;
} {
  let statePath: string | undefined;
  let port: number | undefined;
  let open = true;
  let rebuild = false;
  let reconcile = false;
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--state") {
      const value = argv[++i];
      if (value === undefined || value.startsWith("-")) {
        throw new Error("--state needs a path");
      }
      statePath = value;
      continue;
    }
    if (arg === "--port") {
      const value = argv[++i];
      // Rejected rather than coerced: `--port abc` silently becoming NaN and
      // then vite's default is a worse outcome than refusing to start.
      if (value === undefined || !/^\d+$/.test(value)) {
        throw new Error("--port needs a number");
      }
      const parsed = Number(value);
      if (parsed < 1 || parsed > 65535) throw new Error("--port is out of range");
      port = parsed;
      continue;
    }
    if (arg === "--no-open") {
      open = false;
      continue;
    }
    if (arg === "--rebuild") {
      rebuild = true;
      continue;
    }
    if (arg === "--reconcile") {
      reconcile = true;
      continue;
    }
    // Read positionally, the subcommand was invisible behind a preceding flag:
    // `prq --state x sync` silently opened the dashboard instead of syncing.
    if (!arg.startsWith("-")) positional.push(arg);
  }
  return { command: positional[0], positional, statePath, port, open, rebuild, reconcile };
}

/**
 * `prq projects [list | add <provider> <path> | rm <provider> <path>]`
 *
 * The web UI is the comfortable way to do this; a command exists because adding
 * a project is the first thing anybody does and booting a browser to do it is a
 * poor first run.
 */
function projectsCommand(store: Store, args: string[]): void {
  const [action, provider, path] = args;

  if (action === undefined || action === "list") {
    const rows = store.projects();
    if (rows.length === 0) {
      process.stdout.write("no projects tracked\n");
      return;
    }
    for (const row of rows) {
      // The mark is printed, not implied by omission: an inactive project is
      // still tracked and its history still counts, it is merely not fetched.
      process.stdout.write(
        `${row.provider}\t${row.path}${row.active ? "" : "\t(inactive)"}\n`,
      );
    }
    return;
  }

  if (provider !== "github" && provider !== "gitlab") {
    throw new Error(`provider must be github or gitlab, not ${JSON.stringify(provider ?? "")}`);
  }
  if (path === undefined || path === "") {
    throw new Error(`${action} needs a project path`);
  }

  if (action === "add") {
    const added = store.addProject(provider, path, new Date());
    process.stdout.write(
      added
        ? `added ${provider}:${path} — run \`prq sync\` and \`prq census\`\n`
        : `${provider}:${path} was already tracked\n`,
    );
    return;
  }

  if (action === "rm") {
    const removed = store.removeProject(provider, path);
    // Says what it did *not* do, because the history surviving is the surprising
    // half and it is what makes re-adding free.
    process.stdout.write(
      removed
        ? `removed ${provider}:${path} — its stored history is kept, so adding it back needs no census\n`
        : `${provider}:${path} was not tracked\n`,
    );
    return;
  }

  if (action === "deactivate" || action === "activate") {
    const active = action === "activate";
    const changed = store.setProjectActive(provider, path, active);
    process.stdout.write(
      !changed
        ? `${provider}:${path} is not tracked\n`
        : active
          ? `${provider}:${path} is active — it will be fetched again\n`
          : // The half worth stating: it stops being fetched and stops nothing else.
            `${provider}:${path} is inactive — no longer synced or censused, ` +
            `its stored history still counts everywhere\n`,
    );
    return;
  }

  throw new Error(
    `unknown projects action ${JSON.stringify(action)} — list, add, rm, activate or deactivate`,
  );
}

async function initConfig(): Promise<void> {
  const path = configPath();
  if (await Bun.file(path).exists()) {
    process.stdout.write(`config already exists: ${path}\n`);
    return;
  }
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(path, EXAMPLE_CONFIG);
  process.stdout.write(`wrote ${path}\n`);
}

const DEFAULT_WEB_PORT = 4177;

/**
 * Boots the browser dashboard.
 *
 * The store is deliberately **not** opened here: the web server opens it per
 * request, and holding a second handle open for the life of the dev server would
 * leave WAL sidecars behind for no benefit.
 */
async function runWeb(
  override: string | undefined,
  port: number,
  openBrowser: boolean,
): Promise<void> {
  const repo = join(import.meta.dir, "..");
  const config = join(repo, "web", "vite.config.ts");
  const vite = join(repo, "node_modules", "vite", "bin", "vite.js");
  for (const required of [config, vite]) {
    if (!(await Bun.file(required).exists())) {
      throw new Error(
        `missing ${required} — 'prq web' needs the source tree and its installed ` +
          "dependencies, so it does not work from the compiled binary",
      );
    }
  }

  const loaded = await loadConfig();
  const state = resolveStorePath(override ?? loaded.statePath);
  const url = `http://localhost:${port}`;
  process.stdout.write(`prq web — ${url}\nstate:  ${state}\n`);

  // `--bun` is load-bearing, and vite's own binary is invoked directly rather
  // than through a package script. Vite's bin carries `#!/usr/bin/env node`, so
  // anything that honours the shebang hands the dev server and all SSR to Node,
  // where every server function dies on `bun:sqlite` with "Received protocol
  // 'bun:'" — silently, right up until the database is touched.
  //
  // Unlike `open` and `pbcopy`, this child gets the full environment: it *is* the
  // application, and syncing from it shells out to `gh` and `glab`, which need
  // HOME and their own configuration.
  const server = Bun.spawn(
    ["bun", "--bun", vite, "dev", "--config", config, "--port", String(port)],
    {
      cwd: repo,
      env: { ...process.env, PRQ_STATE: state },
      stdout: "inherit",
      stderr: "inherit",
    },
  );

  if (openBrowser) {
    // Waits for the port rather than guessing: opening a browser at a dead
    // address shows an error page the user then has to reload by hand.
    const ready = await waitForPort(port, server);
    if (ready) {
      Bun.spawn(["open", "--", url], { env: { PATH: process.env.PATH ?? "" } });
    }
  }

  const code = await server.exited;
  if (code !== 0) throw new SilentFailure();
}

/** Resolves true once the port accepts a connection, false if the server died. */
async function waitForPort(port: number, server: Bun.Subprocess): Promise<boolean> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (server.exitCode !== null) return false;
    try {
      const socket = await Bun.connect({
        hostname: "127.0.0.1",
        port,
        socket: { data() {} },
      });
      socket.end();
      return true;
    } catch {
      await Bun.sleep(100);
    }
  }
  return false;
}

/**
 * The request log, plus a line on stderr for anything that went wrong.
 *
 * A retry is a pause, and a silent pause is indistinguishable from a hang
 * (wayfinder ticket 0030). This is where a throttle stops being invisible: every
 * failed attempt says which class it was and what the response asked for, as it
 * happens, rather than after the command has finished deciding what to do.
 */
function loud(store: Store): TrafficSink {
  return {
    recordRequest(request) {
      store.recordRequest(request);
      if (request.failure === null) return;
      const after = request.signals.retryAfter;
      process.stderr.write(
        `  ${request.provider} ${request.query}: ${request.failure}` +
          ` (attempt ${request.attempt}${after === null ? "" : `, retry-after ${after}`})` +
          ` — ${request.detail ?? "no detail"}\n`,
      );
    },
    // Forwarded, not dropped: this is the pacer's only input, and a wrapper that
    // swallowed it would silently switch pacing off for exactly the two commands
    // that do the most fetching.
    recentSpend: (provider, windowMs) => store.recentSpend(provider, windowMs),
  };
}

/** Exits non-zero without printing again — the message is already out. */
class SilentFailure extends Error {}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const { command, positional, statePath: override, port, open, rebuild, reconcile } =
    parseArgs(args);

  if (args.includes("--help") || args.includes("-h")) {
    let effective = storePath();
    try {
      const { statePath } = await loadConfig();
      effective = resolveStorePath(override ?? statePath);
    } catch {
      // No config yet; the default is the honest answer.
    }
    process.stdout.write(
      "prq — open pull and merge requests that concern you\n\n" +
        "  prq            open the dashboard on the last synced state\n" +
        "  prq web        open the same board in a browser\n" +
        "  prq sync       sync every configured provider, then report what changed\n" +
        "  prq census     read what moved, in the projects that moved at all\n" +
        "  prq drain      work through the queue and exit — what a schedule runs\n" +
        "  prq queue      what is outstanding, and how paced the last minute was\n" +
        "  prq init       write an example config\n" +
        "  --state <path> use this state database instead of the configured one\n" +
        "  --port <n>     port for `web` (default 4177)\n" +
        "  --no-open      do not launch a browser for `web`\n" +
        "  --reconcile    for `census`: also drop pull requests that no longer exist\n" +
        "  --rebuild      for `census`: re-read every project whole, payloads and all\n" +
        `\nconfig: ${configPath()}\nstate:  ${effective}\n`,
    );
    return;
  }

  if (command === "init") {
    await initConfig();
    return;
  }

  if (command === "web") {
    await runWeb(override, port ?? DEFAULT_WEB_PORT, open);
    return;
  }

  const config = await loadConfig();
  const store = await Store.open(resolveStorePath(override ?? config.statePath));
  // From here on every forge request this process makes leaves a row behind,
  // successes included. The census is the one that matters: it is minutes long,
  // and a throttle inside it used to leave nothing but an overwritten
  // `census_run` row (wayfinder ticket 0027).
  //
  // `sync` and `census` get the talkative sink; the dashboard does not, because
  // stderr lands on top of a painted screen.
  observeTraffic(command === "sync" || command === "census" ? loud(store) : store);

  // Seeds a fresh database from the config once, then reads the store for good.
  const tracking = openTracking(store, config, new Date());
  for (const notice of tracking.notices) process.stderr.write(`note: ${notice}\n`);

  if (
    tracking.projects.github.length + tracking.projects.gitlab.length === 0 &&
    command !== "projects"
  ) {
    // Said here rather than thrown from the parser: the fix is a command, not an
    // edit to a file.
    process.stderr.write(
      "no projects tracked — add one with `prq projects add github owner/repo`\n",
    );
  }

  // Every path out of here must close the store, or the WAL sidecars outlive the
  // process still carrying a copy of the data.
  try {
    if (command === "projects") {
      projectsCommand(store, positional.slice(1));
      return;
    }

    if (command === "sync") {
      const outcome = await performSync(store, tracking.projects);
      for (const failure of outcome.failures) {
        process.stderr.write(`INCOMPLETE — ${failure}\n`);
      }
      for (const p of outcome.byProvider) {
        if (p.prs.length === 0 && p.sync === null && p.failures.length === 0) continue;
        const state =
          p.failures.length > 0
            ? "not committed"
            : p.baselineReset
              ? "baseline set"
              : `${p.changes.length} change(s)`;
        process.stdout.write(`${p.provider}: ${p.prs.length} open, ${state}\n`);
      }
      if (outcome.failures.length > 0) throw new SilentFailure();
      return;
    }

    if (command === "census" || command === "drain") {
      // `census` enqueues the tracked projects and then drains, so somebody who
      // installed no schedule gets exactly the behaviour they had before the
      // queue existed. `drain` skips the enqueue and works through whatever is
      // outstanding, which is what a cron entry runs (wayfinder ticket 0031).
      //
      // The tracked list, not the config's: `prq projects add` writes to the
      // store, and a census reading the file would silently skip a project the
      // driver had just added and censused nothing for.
      if (command === "census") {
        // The sweep comes first and covers **every** project, because "what still
        // exists" is a different question from "what moved" — an index page is
        // numbers and instants, 0.66s against 4.43s for the same page of payloads.
        if (reconcile) {
          const swept = await reconcileAll(store, tracking.projects, undefined, (repo, gone) => {
            process.stdout.write(`${repo} — ${gone} pull request(s) no longer exist\n`);
          });
          process.stdout.write(
            `indexed ${swept.indexed} project(s), dropped ${swept.pruned} row(s)\n`,
          );
        }

        // Then one request for the whole fleet, before any of it is queued: a
        // project whose pull requests were all merged months ago has nothing to
        // say, and asking it anyway is the waste this exists to remove. A rebuild
        // skips the probe — it is re-reading everything by definition.
        const narrowed = rebuild
          ? null
          : await narrowToMoved(store, tracking.projects).catch(() => null);
        const worth = narrowed?.projects ?? tracking.projects;
        if (narrowed !== null && narrowed.skipped.length > 0) {
          process.stdout.write(
            `${narrowed.skipped.length} project(s) unchanged, not queued\n`,
          );
        }
        const added = enqueueCensus(store, worth, new Date(), rebuild);
        const outstanding = store.jobs().length;
        if (outstanding > added) {
          process.stdout.write(`${outstanding - added} project(s) were already queued\n`);
        }
      }

      // Progress is printed as each project lands, not collected and dumped at
      // the end: a cold run takes minutes, and silence for minutes is
      // indistinguishable from a hang.
      const outcome = await drain(store, {
        onProgress: (p) => {
          const state =
            p.failed !== null
              ? `FAILED — ${p.failed}`
              : p.truncated
                ? `${p.prs} pull requests, TRUNCATED at the paging ceiling`
                : p.scope === "incremental"
                  ? `${p.prs} moved, ${p.reviews} review(s)`
                  : `${p.prs} pull requests, ${p.reviews} review(s)`;
          process.stdout.write(`${p.provider}:${p.repo} — ${state}\n`);
        },
      });
      for (const deferred of outcome.deferred) {
        process.stderr.write(
          `DEFERRED — ${deferred.provider}:${deferred.repo}: ${deferred.failure}` +
            `${deferred.notBefore === null ? "" : ` until ${deferred.notBefore}`}\n`,
        );
      }
      const failed = outcome.done.filter((r) => r.failed !== null);
      const read = outcome.done.reduce((n, r) => n + r.prs, 0);
      process.stdout.write(
        `\n${read} pull request(s) read across ${outcome.done.length - failed.length} project(s)` +
          `${outcome.remaining === 0 ? "" : `, ${outcome.remaining} still queued`}\n`,
      );

      // The census and the board are different reads of different data, and the
      // difference is invisible from here: somebody who has just watched prq
      // fetch pull requests reasonably expects the board to move, and it cannot.
      // A census is repo-wide and all-states; it never asks `involves:@me`, so it
      // never learns whether a review is requested of *you* — the board's rows
      // are not derivable from what it stored. Said once, only when a read
      // actually landed and the board is the staler of the two.
      if (read > 0) {
        const board = PROVIDER_ORDER.map((p) => store.lastSync(p)?.at ?? null).filter(
          (at): at is string => at !== null,
        );
        const stalest = board.length === 0 ? null : board.sort()[0]!;
        process.stdout.write(
          stalest === null
            ? "the board is a separate read and has never been synced — `prq sync` fills it\n"
            : `the board is a separate read, still ${relativeAge(stalest)} old — ` +
              "`prq sync` refreshes it\n",
        );
      }
      if (failed.length > 0 || outcome.deferred.length > 0) throw new SilentFailure();
      return;
    }

    if (command === "queue") {
      const outstanding = store.jobs();
      if (outstanding.length === 0) {
        process.stdout.write("nothing queued\n");
      }
      for (const job of outstanding) {
        const held = job.claimedAt === null ? "" : ` held by ${job.claimedBy} since ${job.claimedAt}`;
        const held2 = job.notBefore === null ? "" : ` waiting until ${job.notBefore}`;
        process.stdout.write(
          `${job.kind} ${job.provider}:${job.repo}` +
            `${job.whole ? " (whole)" : ""} attempts=${job.attempts}${held}${held2}\n`,
        );
      }
      // The pacer's own view, because "why is this slow" and "how much of the
      // minute have I spent" are the same question.
      for (const provider of ["github", "gitlab"] as const) {
        const spent = store
          .recentSpend(provider, WINDOW_MS)
          .reduce((total, row) => total + row.ms, 0);
        if (spent === 0) continue;
        process.stdout.write(
          `${provider}: ${(spent / 1000).toFixed(1)}s of ${(DUTY_BUDGET_MS / 1000).toFixed(0)}s` +
            ` spent in the last minute\n`,
        );
      }
      return;
    }

    const initial = readAll(store);
    await runApp({
      prs: initial.prs,
      changes: initial.changes,
      viewer: viewersOf(initial.byProvider),
      repos: [...config.projects.github, ...config.projects.gitlab],
      lastSync: oldestSync(initial.byProvider),
      baselineReset: initial.byProvider.some((p) => p.baselineReset),
      failures: initial.failures,
      sync: async (signal: AbortSignal) => {
        const next = await performSync(store, config.projects, signal);
        return {
          prs: next.prs,
          changes: next.changes,
          failures: next.failures,
          at: oldestSync(next.byProvider) ?? new Date(),
          viewer: viewersOf(next.byProvider),
          baselineReset: next.byProvider.some((p) => p.baselineReset),
        };
      },
    });
  } finally {
    // Before the close, so a late request cannot reach a closed handle.
    observeTraffic(null);
    store.close();
  }
}

// Only when run as the program. Importing this module — as the tests do, for
// `syncProvider` and `parseArgs` — must not execute the CLI.
if (import.meta.main) {
  main().catch((error: unknown) => {
    if (error instanceof SilentFailure) process.exit(1);
    const wrapped = error as { message?: string; cause?: { message?: string } };
    process.stderr.write(`${wrapped?.message ?? String(error)}\n`);
    // loadConfig wraps the YAML parser's error, which carries the line and
    // column; without this the useful half is discarded.
    if (wrapped?.cause?.message) {
      process.stderr.write(`  cause: ${wrapped.cause.message}\n`);
    }
    process.exit(1);
  });
}
