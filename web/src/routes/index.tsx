/**
 * The board.
 *
 * Grouping, filter and selection live in the URL, so a reload or a back button
 * restores the view — the TUI holds all three in memory and loses them on exit.
 *
 * The loader calls `getBoard`, which never touches the network. Syncing is the
 * button and nothing else. That is the invariant the tool is built on: a refresh
 * you did not ask for cannot destroy the diff.
 */

import { createFileRoute, Link, useLoaderData, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { byPr } from "../../../src/changes";
import { flatten, groupIntoBuckets } from "../../../src/domain";
import { matchesFilter } from "../../../src/render";
import { DetailDrawer } from "../components/detail-drawer";
import { boardRowId, Row } from "../components/row";
import { BUCKET_TONE, Button, Pill } from "../components/ui";
import {
  FilterSearch,
  PageShell,
  PageToolbar,
  ToolbarActions,
  ToolbarSummary,
} from "../components/chrome";
import { PAGE_FRAME, TABLE_HEADER, TOOLBAR_CONTROL } from "../components/system";
import { SyncAges } from "../components/sync-status";
import { getBoard, runSync } from "../server/board";
import { VariantB, VariantC } from "../components/board-prototype";
import { PulseSummary } from "../components/pulse-summary";

/**
 * Every parameter is optional, and the annotation below is what makes that true
 * for the type system too. Inferred, the validator's return has *required* keys
 * holding `undefined`, which forces every `Link` in the app — including the nav
 * bar, which knows nothing about the board — to restate all six.
 */
export interface BoardSearch {
  q?: string;
  flat?: boolean;
  pr?: string;
  changed?: boolean;
  prov?: "github" | "gitlab";
  nodraft?: boolean;
  /** PROTOTYPE — A scan, B inbox, C pulse. Absent is A. */
  variant?: "B" | "C";
}

export const Route = createFileRoute("/")({
  validateSearch: (search: Record<string, unknown>): BoardSearch => ({
    q: typeof search.q === "string" && search.q !== "" ? search.q : undefined,
    // Absent means grouped, because grouping by relevance is the whole point.
    flat: search.flat === true || search.flat === "true" ? true : undefined,
    pr: typeof search.pr === "string" ? search.pr : undefined,
    /**
     * The three filters the text box provably cannot express. `q` already
     * matches title, repo, author and number, so anything textual would be
     * duplicate machinery; these are structural.
     *
     * `changed` is the TUI's `c` key, which the board never had — the one
     * genuine feature gap between the two front-ends.
     */
    changed: search.changed === true || search.changed === "true" ? true : undefined,
    prov:
      search.prov === "github" || search.prov === "gitlab" ? search.prov : undefined,
    nodraft: search.nodraft === true || search.nodraft === "true" ? true : undefined,
    variant: search.variant === "B" || search.variant === "C" ? search.variant : undefined,
  }),
  loader: () => getBoard(),
  component: Board,
});

function Board() {
  const board = Route.useLoaderData();
  const syncStatus = useLoaderData({ from: "__root__" });
  const { q, flat, pr: selectedId, changed, prov, nodraft, variant } = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();

  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  /**
   * A scan that failed commits nothing, so its failures are **not** in the store
   * and re-reading after the sync cannot recover them. Without holding them here
   * the board silently showed only the half it could see — the exact failure this
   * tool exists to prevent. They are dropped on reload, because nothing persisted
   * them; the CLI has the same property, having printed them once.
   */
  const [scanFailures, setScanFailures] = useState<string[]>([]);

  const now = useMemo(() => new Date(board.now), [board.now]);
  const changesByPr = useMemo(() => byPr(board.changes), [board.changes]);
  const filter = q ?? "";
  const filtered = filter !== "" || changed === true || prov !== undefined || nodraft === true;
  const visible = useMemo(
    () => board.prs.filter(
      (pr) =>
        matchesFilter(pr, filter) &&
        (prov === undefined || pr.provider === prov) &&
        (nodraft !== true || !pr.draft) &&
        // Departures have no current row; the pulse summary retains them.
        (changed !== true || (changesByPr.get(pr.id)?.length ?? 0) > 0),
    ),
    [board.prs, filter, prov, nodraft, changed, changesByPr],
  );
  const selected = board.prs.find((pr) => pr.id === selectedId) ?? null;
  const buckets = useMemo(() => flat ? null : groupIntoBuckets(visible), [flat, visible]);
  const ordered = useMemo(
    () => flat ? flatten(visible) : buckets!.flatMap((bucket) => bucket.items),
    [flat, visible, buckets],
  );

  const search = useMemo(
    () => ({ q, flat, pr: selectedId, changed, prov, nodraft, variant }),
    [q, flat, selectedId, changed, prov, nodraft, variant],
  );

  function closeDetail() {
    void navigate({
      search: { ...search, pr: undefined },
      replace: true,
      resetScroll: false,
    });
  }


  async function sync() {
    setSyncing(true);
    setSyncError(null);
    try {
      const result = await runSync();
      setScanFailures(result.failures);
      await router.invalidate();
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : String(error));
    } finally {
      setSyncing(false);
    }
  }

  // Deduplicated: a provider whose stored state is also unreadable would
  // otherwise be reported twice with the same words.
  const failures = [...new Set([...board.failures, ...scanFailures])];

  useEffect(() => {
    if (selectedId === undefined) return;
    document.getElementById(boardRowId(selectedId))?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  useEffect(() => {
    if (variant === "B" || variant === "C") return;
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)
      ) {
        return;
      }
      const at = ordered.findIndex((pr) => pr.id === selectedId);

      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        if (ordered.length === 0) return;
        const idx =
          e.key === "j"
            ? at === -1
              ? 0
              : Math.min(ordered.length - 1, at + 1)
            : at === -1
              ? 0
              : Math.max(0, at - 1);
        const id = ordered[idx]?.id;
        if (id !== undefined) {
          void navigate({
            search: { ...search, pr: id },
            replace: true,
            resetScroll: false,
          });
        }
        return;
      }
      if (e.key === "/" && selected === null) {
        e.preventDefault();
        document.getElementById("board-filter")?.focus();
        return;
      }
      if (e.key === "o" && selected?.url) {
        e.preventDefault();
        window.open(selected.url, "_blank", "noopener,noreferrer");
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ordered, selectedId, selected, search, navigate, variant]);

  return (
    <>
      {variant === "B" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <h1 className="sr-only">Board</h1>
          <VariantB prs={board.prs} changesByPr={changesByPr} now={now} />
        </div>
      ) : variant === "C" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <h1 className="sr-only">Board</h1>
          <VariantC
            prs={board.prs}
            changes={board.changes}
            changesByPr={changesByPr}
            now={now}
          />
        </div>
      ) : (
    <PageShell>
      <PageToolbar title="Board">
        <ToolbarSummary>
          {board.viewer === "" ? "not synced" : board.viewer}
          {" · "}
          {filtered ? `${visible.length} of ${board.prs.length} open` : `${board.prs.length} open`}
          {" · "}
          {board.projects.length} project{board.projects.length === 1 ? "" : "s"}
          {/* The bar shows these from `md` up; below it, they live here. */}
          {syncStatus !== null && syncStatus.forges.length > 0 && (
            <span className="md:hidden">
              {" · "}
              <SyncAges status={syncStatus} className="inline-flex flex-wrap" />
            </span>
          )}
        </ToolbarSummary>

        <ToolbarActions>
          <FilterSearch
            id="board-filter"
            value={filter}
            placeholder="Filter pull requests"
            label="Filter pull requests"
            onChange={(q) =>
              void navigate({
                search: { ...search, q: q || undefined },
                replace: true,
                resetScroll: false,
              })
            }
          />

            <Link
              to="/"
              search={{ ...search, changed: changed ? undefined : true }}
              resetScroll={false}
              title="Only pull requests changed since the last sync"
              aria-current={changed === true ? "true" : undefined}
              className="rounded-md"
            >
              <Pill active={changed === true}>Changed</Pill>
            </Link>

            <select
              aria-label="Filter by forge"
              value={prov ?? ""}
              onChange={(event) => {
                const value = event.target.value;
                void navigate({
                  search: { ...search, prov: value === "github" || value === "gitlab" ? value : undefined },
                  resetScroll: false,
                });
              }}
              className={TOOLBAR_CONTROL}
            >
              <option value="">All forges</option>
              <option value="github">GitHub</option>
              <option value="gitlab">GitLab</option>
            </select>

            <Link
              to="/"
              search={{ ...search, nodraft: nodraft ? undefined : true }}
              resetScroll={false}
              title="Hide drafts"
              aria-current={nodraft === true ? "true" : undefined}
              className="rounded-md"
            >
              <Pill active={nodraft === true}>Hide drafts</Pill>
            </Link>

            <div role="group" aria-label="Board layout" className="flex items-center gap-1">
              <Link
                to="/"
                search={{ ...search, flat: undefined }}
                resetScroll={false}
                title="Group by what needs your attention"
                aria-current={!flat ? "true" : undefined}
                className="rounded-md"
              >
                <Pill active={!flat}>Grouped</Pill>
              </Link>
              <Link
                to="/"
                search={{ ...search, flat: true }}
                resetScroll={false}
                title="Show one list"
                aria-current={flat === true ? "true" : undefined}
                className="rounded-md"
              >
                <Pill active={flat === true}>List</Pill>
              </Link>
            </div>

            {filtered && (
              <Link
                to="/"
                search={{ ...search, q: undefined, changed: undefined, prov: undefined, nodraft: undefined }}
                resetScroll={false}
                className="rounded-md"
              >
                <Pill active={false}>Reset filters</Pill>
              </Link>
            )}

            <Button
              variant="primary"
              size="toolbar"
              onClick={sync}
              disabled={syncing}
              aria-busy={syncing}
            >
              {syncing ? "Syncing…" : "Sync"}
            </Button>
        </ToolbarActions>
      </PageToolbar>

      {(failures.length > 0 || syncError !== null || board.baselineReset) && (
        <div className="shrink-0 border-b border-border-muted bg-surface">
          <div className={`${PAGE_FRAME} space-y-1 py-2`}>
          {board.baselineReset && (
            <p role="status" className="text-body text-accent">
              Baseline set — the next sync is the first that can report changes.
            </p>
          )}
          {failures.map((failure) => (
            <p key={failure} role="status" className="text-body text-attention">
              Incomplete — {failure}. Previous rows are still shown.
            </p>
          ))}
          {syncError !== null && (
            <p role="alert" className="text-body text-danger">Sync failed — {syncError}</p>
          )}
          </div>
        </div>
      )}


      <div className={`${PAGE_FRAME} min-h-0 flex-1 overflow-y-auto`}>
        <main aria-busy={syncing}>
          {board.lastSync !== null && !board.baselineReset && (
            <PulseSummary
              prs={visible}
              changes={board.changes}
              changesByPr={changesByPr}
              selectedId={selectedId ?? null}
              now={now}
              filtered={filtered}
            />
          )}
          {visible.length === 0 ? (
            <Empty synced={board.lastSync !== null} filtered={filtered} />
          ) : flat ? (
            <ul>
              {ordered.map((pr) => (
                <li key={pr.id}>
                  <Row
                    pr={pr}
                    changes={changesByPr.get(pr.id) ?? []}
                    selected={pr.id === selectedId}
                    now={now}
                  />
                </li>
              ))}
            </ul>
          ) : (
            buckets!.map((bucket) => (
              <section key={bucket.id}>
                <div
                  className={`${TABLE_HEADER} sticky top-0 z-10 flex items-center gap-2 border-b border-border-muted bg-surface`}
                >
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 rounded-full ${BUCKET_TONE[bucket.id].dot}`}
                  />
                  {/*
                   * The count is a sibling of the heading, not part of it. Glued
                   * together the accessible name measured as `Awaiting me2`,
                   * which a screen reader says as "Awaiting me two"; the
                   * `aria-label` restates the pair with the separation a sighted
                   * reader gets for free from the gap.
                   */}
                  <h2
                    className="text-group text-fg"
                    aria-label={`${bucket.label}, ${bucket.items.length} pull request${
                      bucket.items.length === 1 ? "" : "s"
                    }`}
                  >
                    {bucket.label}
                  </h2>
                  <span className="font-mono text-num text-fg-muted">
                    {bucket.items.length}
                  </span>
                </div>
                <ul>
                  {bucket.items.map((pr) => (
                    <li key={pr.id}>
                      <Row
                        pr={pr}
                        changes={changesByPr.get(pr.id) ?? []}
                        selected={pr.id === selectedId}
                        now={now}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </main>
      </div>

      {selected !== null && (
        <DetailDrawer selected={selected} now={now} changesByPr={changesByPr} onClose={closeDetail} />
      )}
    </PageShell>
      )}
    </>
  );
}

function Empty({ synced, filtered }: { synced: boolean; filtered: boolean }) {
  if (filtered) {
    return (
      <p role="status" className="py-8 text-body text-fg-muted">
        No pull requests match these filters. Reset filters to see all open pull requests.
      </p>
    );
  }
  return (
    <p role="status" className="py-8 text-body text-fg-muted">
      {synced
        ? "Nothing open concerns you."
        : "Nothing stored yet. Sync to fetch the first baseline."}
    </p>
  );
}

