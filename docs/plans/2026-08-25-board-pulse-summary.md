# Board Pulse Summary Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add Pulse’s changed-since-sync overview as a compact disclosure on the default Board.

**Architecture:** Extract the existing Variant C moved/departed display into a Board-only presentational component. The route computes the existing change inputs once, renders the disclosure before the inventory, and leaves the C prototype intact.

**Tech Stack:** React 19, TypeScript, Tailwind CSS 4, TanStack Router, Bun.

---

### Task 1: Extract the reusable Pulse summary

**Files:**
- Modify: `web/src/components/board-prototype.tsx`
- Create: `web/src/components/pulse-summary.tsx`

**Step 1: Establish the seam**

Move the `moved` / `departed` data presentation out of `VariantC`. Keep C’s quiet-inventory disclosure in its prototype component.

**Step 2: Implement the disclosure**

Render nothing without current or departed changes. Otherwise render a native collapsed button with a stable controlled region id, `aria-expanded`, and `aria-controls`. Its expanded content preserves the departure note and changed rows from Pulse.

**Step 3: Typecheck**

Run: `bun run typecheck`

Expected: PASS.

**Step 4: Commit**

```bash
git add web/src/components/board-prototype.tsx web/src/components/pulse-summary.tsx
git commit -m "feat(web): extract pulse change summary"
```

### Task 2: Integrate it into the default Board

**Files:**
- Modify: `web/src/routes/index.tsx`

**Step 1: Render the summary before inventory**

Pass the Board’s unfiltered `prs`, `changes`, `changesByPr`, and `now` values to `PulseSummary` immediately after the toolbar. Do not alter route search parameters, filters, keyboard shortcuts, grouping, selection, or the Variant C branch.

**Step 2: Typecheck**

Run: `bun run typecheck`

Expected: PASS.

**Step 3: Browser verification**

Drive the local Board at 320px, 768px, 1024px, and 1440px. Confirm the summary is collapsed initially, expands by mouse and keyboard, has accessible state semantics, does not cause console errors, and leaves the inventory usable.

**Step 4: Commit**

```bash
git add web/src/routes/index.tsx
git commit -m "feat(web): add pulse summary to board"
```

### Task 3: Final verification and review

**Files:**
- Review: `web/src/components/pulse-summary.tsx`
- Review: `web/src/routes/index.tsx`

**Step 1: Run full checks**

Run: `bun run check`

Expected: PASS.

**Step 2: Review**

Run the project `/code-review` workflow. Resolve all critical and important findings.

**Step 3: Commit review fixes**

```bash
git add <reviewed-files>
git commit -m "fix(web): address pulse summary review findings"
```
