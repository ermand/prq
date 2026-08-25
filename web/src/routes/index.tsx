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

import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { byPr, type Change } from "../../../src/changes";
import { flatten, groupIntoBuckets, type PullRequest } from "../../../src/domain";
import { matchesFilter, relativeAge } from "../../../src/render";
import { Detail } from "../components/detail";
import { boardRowId, Row } from "../components/row";
import { BUCKET_TONE, Button, Pill } from "../components/ui";
import {
  FilterSearch,
  PageShell,
  PageToolbar,
  ToolbarActions,
  ToolbarSummary,
} from "../components/chrome";
import { PAGE_FRAME, TABLE_HEADER } from "../components/system";
import { getBoard, runSync } from "../server/board";
import { VariantB, VariantC } from "../components/board-prototype";
import { PulseSummary } from "../components/pulse-summary";
import { PrototypeSwitcher, BOARD_VARIANTS } from "../components/prototype-switcher";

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

  const now = new Date(board.now);
  const changesByPr = byPr(board.changes);
  const filter = q ?? "";
  const visible = board.prs.filter(
    (pr) =>
      matchesFilter(pr, filter) &&
      (prov === undefined || pr.provider === prov) &&
      (nodraft !== true || !pr.draft) &&
      // A change entry keyed to this row is what "changed" means; a `left` change
      // has no row to match, which is why departures stay in the header.
      (changed !== true || (changesByPr.get(pr.id)?.length ?? 0) > 0),
  );
  const selected = board.prs.find((pr) => pr.id === selectedId) ?? null;
  const buckets = flat ? null : groupIntoBuckets(visible);
  const ordered = flat ? flatten(visible) : buckets!.flatMap((bucket) => bucket.items);

  /**
   * Every link below spreads this. The router requires a **total** search
   * object, so an earlier attempt to spread `prev` typechecked as optional keys
   * and silently dropped filters; naming all six once is what keeps the
   * compiler able to catch a forgotten one.
   */
  const search = { q, flat, pr: selectedId, changed, prov, nodraft, variant };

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
        (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)
      ) {
        return;
      }
      const ids = ordered.map((pr) => pr.id);
      const at = selectedId === undefined ? -1 : ids.indexOf(selectedId);

      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        if (ids.length === 0) return;
        const idx =
          e.key === "j"
            ? at === -1
              ? 0
              : Math.min(ids.length - 1, at + 1)
            : at === -1
              ? 0
              : Math.max(0, at - 1);
        const id = ids[idx];
        if (id !== undefined) {
          void navigate({
            search: { ...search, pr: id },
            replace: true,
            resetScroll: false,
          });
        }
        return;
      }
      if (e.key === "Escape" && selectedId !== undefined) {
        e.preventDefault();
        closeDetail();
        return;
      }
      if (e.key === "/") {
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
    <PageShell title="Board">
      <PageToolbar>
        <ToolbarSummary>
          {board.viewer === "" ? "not synced" : board.viewer}
          {" · "}
          {board.prs.length} open
          {" · "}
          {board.projects.length} project{board.projects.length === 1 ? "" : "s"}
          {board.lastSync !== null && (
            <> {" · "}synced {relativeAge(board.lastSync, now)} ago</>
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
              title="Only rows that moved since the last sync — the TUI's `c`"
              aria-current={changed === true ? "true" : undefined}
              className="rounded-md"
            >
              <Pill active={changed === true}>changed</Pill>
            </Link>

            <Link
              to="/"
              search={{
                ...search,
                prov:
                  prov === undefined ? "github" : prov === "github" ? "gitlab" : undefined,
              }}
              resetScroll={false}
              title="Filter by forge"
              aria-current={prov !== undefined ? "true" : undefined}
              className="rounded-md"
            >
              <Pill active={prov !== undefined}>
                {prov === undefined ? "forge" : prov === "github" ? "gh" : "gl"}
              </Pill>
            </Link>

            <Link
              to="/"
              search={{ ...search, nodraft: nodraft ? undefined : true }}
              resetScroll={false}
              title="Hide drafts"
              aria-current={nodraft === true ? "true" : undefined}
              className="rounded-md"
            >
              <Pill active={nodraft === true}>no drafts</Pill>
            </Link>

            <Link
              to="/"
              search={{ ...search, flat: flat ? undefined : true }}
              resetScroll={false}
              title={flat ? "Group by what they need from you" : "Show one ungrouped list"}
              aria-current={flat === true ? "true" : undefined}
              className="rounded-md"
            >
              <Pill active={flat === true}>{flat ? "group" : "flat"}</Pill>
            </Link>

            <Button
              variant="primary"
              size="toolbar"
              onClick={sync}
              disabled={syncing}
              aria-busy={syncing}
            >
              {syncing ? "syncing…" : "sync"}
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

      <PulseSummary
        prs={board.prs}
        changes={board.changes}
        changesByPr={changesByPr}
      />

      <div className={`${PAGE_FRAME} min-h-0 flex-1 overflow-y-auto`}>
        <main aria-busy={syncing}>
          {visible.length === 0 ? (
            <Empty synced={board.lastSync !== null} filtered={filter !== ""} />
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

      <DetailDrawer selected={selected} now={now} changesByPr={changesByPr} onClose={closeDetail} />
    </PageShell>
      )}
      {import.meta.env.DEV ? (
        <PrototypeSwitcher from="/" variants={BOARD_VARIANTS} />
      ) : null}
    </>
  );
}

function Empty({ synced, filtered }: { synced: boolean; filtered: boolean }) {
  if (filtered) {
    return (
      <p role="status" className="py-8 text-body text-fg-muted">
        Nothing matches that filter.
      </p>
    );
  }
  return (
    <p role="status" className="py-8 text-body text-fg-muted">
      {synced
        ? "Nothing open concerns you."
        : "Nothing stored yet — press sync to fetch the first baseline."}
    </p>
  );
}

const DRAWER_MS = 200;

/**
 * Overlays the list instead of stealing a column from it. An empty pane sitting
 * in the layout is what made Scan feel wider than every other page; GitHub's
 * issue list does the same trick — the table keeps its width, the panel arrives
 * from the right only after a row is chosen.
 */
function DetailDrawer({
  selected,
  now,
  changesByPr,
  onClose,
}: {
  selected: PullRequest | null;
  now: Date;
  changesByPr: Map<string, Change[]>;
  onClose: () => void;
}) {
  const [pr, setPr] = useState(selected);
  const [open, setOpen] = useState(selected !== null);

  useEffect(() => {
    if (selected !== null) {
      setPr(selected);
      const frame = requestAnimationFrame(() => setOpen(true));
      return () => cancelAnimationFrame(frame);
    }
    setOpen(false);
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const t = window.setTimeout(() => setPr(null), reduce ? 0 : DRAWER_MS);
    return () => window.clearTimeout(t);
  }, [selected]);

  useEffect(() => {
    if (!open) return;
    document.getElementById("board-detail-close")?.focus();
  }, [open]);

  const shown = selected ?? pr;
  if (shown === null) return null;

  return (
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close detail"
        onClick={onClose}
        className={`fixed inset-0 top-12 z-30 bg-canvas-inset/70 motion-safe:transition-opacity motion-safe:duration-200 ${
          open ? "opacity-100" : "opacity-0"
        }`}
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={shown.title}
        className={`fixed inset-y-0 right-0 top-12 z-40 flex w-full max-w-[28rem] flex-col overflow-y-auto border-l border-border-muted bg-surface motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <Detail
          pr={shown}
          changes={changesByPr.get(shown.id) ?? []}
          now={now}
          onClose={onClose}
        />
      </aside>
    </>
  );
}
