/**
 * Page chrome shared by every route: toolbar, empty states, back link.
 *
 * The four list pages used to assemble the same header from local markup —
 * summary type, action cluster, empty copy, sticky table head — and they
 * drifted. Geometry lives in `system.ts`; this file is the markup that uses it.
 */

import type { ReactNode } from "react";
import {
  PAGE_FRAME,
  PAGE_TOOLBAR,
  TOOLBAR_ACTIONS,
  TOOLBAR_CONTENT,
  TOOLBAR_CONTROL,
} from "./system";

export function PageShell({ children }: { children: ReactNode }) {
  return <div className="flex min-h-0 flex-1 flex-col">{children}</div>;
}

export function PageToolbar({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <header className={PAGE_TOOLBAR}>
      <div className={PAGE_FRAME}>
        {title && <h1 className="pt-4 text-title text-fg">{title}</h1>}
        <div className={TOOLBAR_CONTENT}>{children}</div>
      </div>
    </header>
  );
}

export function ToolbarSummary({ children }: { children: ReactNode }) {
  return <span className="min-w-0 text-meta text-fg-muted">{children}</span>;
}

export function ToolbarActions({ children }: { children: ReactNode }) {
  return <div className={TOOLBAR_ACTIONS}>{children}</div>;
}

export function FilterSearch({
  value,
  onChange,
  placeholder,
  label,
  id,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  id?: string;
}) {
  return (
    <div className="relative w-full min-w-0 sm:w-56">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-muted"
      >
        <circle cx="7" cy="7" r="4.5" />
        <path d="m10.5 10.5 3 3" />
      </svg>
      <input
        id={id}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        className={`${TOOLBAR_CONTROL} w-full min-w-0 pl-9`}
      />
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p role="status" className={`${PAGE_FRAME} py-8 text-body text-fg-muted`}>
      {children}
    </p>
  );
}

export function EmptyCentered({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-0 flex-1 items-center justify-center px-4">
      <h1 className="sr-only">{title}</h1>
      <p className="max-w-md text-center text-body leading-relaxed text-fg-muted">
        {children}
      </p>
    </main>
  );
}

/** Back to a list from a detail. One hover, every page. */
export const BACK_LINK = "shrink-0 text-meta text-fg-muted hover:text-accent";
