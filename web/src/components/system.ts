/**
 * Application geometry.
 *
 * The first design-system pass unified colours and typography but left each page
 * free to invent its own container, toolbar, row and control dimensions. Measured
 * at 1568px: Projects was 1568px wide, People 1088px, Settings 1024px; page
 * headers were 45–50.5px, rows 37.5–42.5px, and controls 24–29.5px.
 *
 * These constants are intentionally boring. A page may have different content;
 * it may not have different geometry without naming the exception beside it.
 */

/** GitHub-style application content width: roomy, bounded, identical everywhere. */
export const PAGE_FRAME = "mx-auto box-border w-full max-w-[80rem] px-3 sm:px-4";
/** Global application bar. */
export const APP_NAV = "h-12 shrink-0 border-b border-border-muted bg-canvas";

/** Standard page-level toolbar surface. */
export const PAGE_TOOLBAR = "shrink-0 border-b border-border-muted bg-surface";

/** Standard toolbar contents. Pair with `PAGE_FRAME` unless the page is full-width. */
export const TOOLBAR_CONTENT =
  "flex min-h-14 flex-wrap items-center gap-x-4 gap-y-3 py-3";

/** Right-side cluster: search, pills, primary action. */
export const TOOLBAR_ACTIONS =
  "flex w-full max-w-full flex-wrap items-center gap-2 sm:ml-auto sm:w-auto sm:justify-end";

/** Column headers and data rows share a fixed vertical rhythm. */
export const TABLE_HEADER = "min-h-8";
export const TABLE_ROW = "min-h-10";

/**
 * Sticky column strip shared by every data table. Pages invent columns; they
 * do not invent a second header surface.
 */
export const TABLE_HEAD = `${TABLE_HEADER} sticky top-0 z-10 border-b border-border-muted bg-surface text-label tracking-wide text-fg-muted uppercase backdrop-blur`;

/** A row that is a link or otherwise clickable. */
export const TABLE_ROW_HOVER = "hover:bg-surface";

/** Dense rows inside a detail section; distinct from the primary 40px lists. */
export const SUBTABLE_ROW = "min-h-8";

/**
 * The clickable body of a pull-request row, shared by the board list and the
 * pulse panel — the last string those two still held a copy of each.
 *
 * The padding is symmetric because the trailing column is text: measured at
 * 1568px, the author's glyphs ended at x=1364 and the forge column's divider
 * began at x=1364, so a login sat against the border with nothing between them.
 */
export const PR_ROW_BODY = `${TABLE_ROW} flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 lg:flex-nowrap lg:py-0`;

/** Search/select/primary actions in page toolbars. */
export const TOOLBAR_CONTROL =
  "h-8 rounded-md border border-border bg-canvas px-3 font-sans text-chip leading-none text-fg transition-colors placeholder:text-fg-subtle hover:border-fg-muted focus:border-accent";

/** Compact actions inside rows. */
export const ROW_CONTROL =
  "h-7 rounded-md border px-2 font-sans text-chip leading-none transition-colors";
