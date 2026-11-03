/**
 * PROTOTYPE switcher — not part of the product.
 * Hidden unless `import.meta.env.DEV`. Arrow keys cycle when no field is focused.
 */

import { useEffect } from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";

export const BOARD_VARIANTS = [
  { key: "A", name: "Scan" },
  { key: "B", name: "Inbox" },
  { key: "C", name: "Pulse" },
] as const;

type Variant = { key: string; name: string };

export function PrototypeSwitcher({
  from,
  variants,
}: {
  from: "/" | "/repos" | "/people";
  variants: readonly Variant[];
}) {
  const navigate = useNavigate({ from });
  const search = useSearch({ from });
  const current = (search.variant ?? "A") as string;
  const idx = Math.max(0, variants.findIndex((v) => v.key === current));
  const label = variants[idx] ?? variants[0]!;

  function go(delta: number) {
    const next = variants[(idx + delta + variants.length) % variants.length]!;
    void navigate({
      search: (prev) => ({
        ...prev,
        variant: next.key === "B" || next.key === "C" ? next.key : undefined,
      }),
      replace: true,
      resetScroll: false,
    });
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      go(e.key === "ArrowRight" ? 1 : -1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [current]);

  return (
    <div role="region" aria-label="Layout previews" className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center">
      <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-fg bg-canvas px-2 py-1 font-sans text-chip text-fg shadow-lg">
        <button
          type="button"
          aria-label="Previous variant"
          onClick={() => go(-1)}
          className="grid h-7 w-7 place-items-center rounded-full hover:bg-surface"
        >
          ←
        </button>
        <span className="min-w-36 text-center">
          {label.key} — {label.name}
        </span>
        <button
          type="button"
          aria-label="Next variant"
          onClick={() => go(1)}
          className="grid h-7 w-7 place-items-center rounded-full hover:bg-surface"
        >
          →
        </button>
      </div>
    </div>
  );
}
