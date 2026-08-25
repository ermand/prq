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

export function PageShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <h1 className="sr-only">{title}</h1>
      {children}
    </div>
  );
}

export function PageToolbar({ children }: { children: ReactNode }) {
  return (
    <header className={PAGE_TOOLBAR}>
      <div className={`${PAGE_FRAME} ${TOOLBAR_CONTENT}`}>{children}</div>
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
    <input
      id={id}
      type="search"
      value={value}
      placeholder={placeholder}
      aria-label={label}
      onChange={(e) => onChange(e.target.value)}
      className={`${TOOLBAR_CONTROL} w-full min-w-40 sm:w-48`}
    />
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
