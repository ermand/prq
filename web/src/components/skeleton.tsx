/**
 * What a navigation looks like while its loader runs.
 *
 * One skeleton for four routes rather than one per page, because it is wired at
 * the router (`defaultPendingComponent`) where the pending state actually is.
 * Heights match `TABLE_HEADER` / `TABLE_ROW` so the column strip and first row
 * sit where the real ones will.
 */

import { PAGE_FRAME, PAGE_TOOLBAR, TABLE_HEADER, TABLE_ROW, TOOLBAR_CONTENT } from "./system";

const ROWS = Array.from({ length: 12 }, (_, i) => i);

function Bar({ className }: { className: string }) {
  return <span className={`block h-3 rounded bg-surface-raised motion-safe:animate-pulse ${className}`} />;
}

export function TableSkeleton() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading table"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="shrink-0 bg-surface">
        <div className={`${PAGE_FRAME} pt-4 pb-1`}>
          <Bar className="h-5 w-24" />
        </div>
      </div>
      <div className={PAGE_TOOLBAR}>
        <div className={`${PAGE_FRAME} ${TOOLBAR_CONTENT}`}>
          <Bar className="w-64" />
          <Bar className="ml-auto h-8 w-48" />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        <div className={PAGE_FRAME}>
          <div className={`${TABLE_HEADER} flex items-center gap-3 border-b border-border-muted bg-surface`}>
            <Bar className="w-24" />
            <Bar className="ml-auto w-10" />
            <Bar className="w-10" />
            <Bar className="w-10" />
            <Bar className="w-10" />
          </div>

          {ROWS.map((i) => (
            <div
              key={i}
              className={`${TABLE_ROW} flex items-center gap-3 border-b border-border-muted`}
            >
              <Bar className="w-6" />
              <Bar className={i % 3 === 0 ? "w-1/3" : i % 3 === 1 ? "w-1/4" : "w-2/5"} />
              <Bar className="ml-auto w-10" />
              <Bar className="w-10" />
              <Bar className="w-10" />
              <Bar className="w-10" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
