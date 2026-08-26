/**
 * Shared presentation primitives.
 *
 * The restraint here is driven by measurement, not taste: 28 of 29 GitHub PRs in
 * the live set have `checks: "none"`, so rendering a badge for it would paint
 * noise across the entire board. The rule is that a badge appears only when it
 * says something — a clean merge state and an absent CI run say nothing.
 */

import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { BucketId, Checks, MergeState, Verdict } from "../../../src/domain";

export type Tone = "urgent" | "warn" | "good" | "bad" | "info" | "mute";

const TONE: Record<Tone, string> = {
  urgent: "bg-attention/15 text-attention ring-attention/30",
  warn: "bg-severe/15 text-severe ring-severe/30",
  good: "bg-success/15 text-success ring-success/30",
  bad: "bg-danger/15 text-danger ring-danger/30",
  info: "bg-accent/15 text-accent ring-accent/30",
  mute: "bg-fg-muted/10 text-fg-muted ring-fg-muted/20",
};

export function Badge({
  tone = "mute",
  children,
  title,
  "aria-label": ariaLabel,
}: {
  tone?: Tone;
  children: ReactNode;
  title?: string;
  /**
   * Spoken form, where the visible text is an abbreviation or carries an arrow.
   * `ci running → green` reads as "ci running right arrow green" or, worse,
   * silently, so the chip says "ci running to green" instead.
   */
  "aria-label"?: string;
}) {
  return (
    <span
      title={title}
      aria-label={ariaLabel}
      className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-sans text-chip leading-none ring-1 ring-inset ${TONE[tone]}`}
    >
      {children}
    </span>
  );
}

/**
 * A filter that lives in the URL, so it survives a reload and can be shared.
 *
 * Rendered as a link rather than a button precisely because it is navigation:
 * middle-click opens the filtered board in a tab, and the back button undoes
 * the filter. A button would have to reimplement both, badly.
 */
export function Pill({
  active,
  children,
  title,
}: {
  active: boolean;
  children: ReactNode;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex h-8 items-center rounded-md border px-3 font-sans text-chip leading-none transition-colors ${
        active
          ? "border-accent/60 bg-accent/15 text-accent"
          : "border-border text-fg-muted hover:border-fg-muted hover:bg-surface hover:text-fg"
      }`}
    >
      {children}
    </span>
  );
}

type ButtonVariant =
  | "primary"
  | "quiet"
  | "secondary"
  | "danger"
  | "warn"
  | "ghost"
  | "dangerGhost"
  | "warnGhost";

const BTN_BASE =
  "inline-flex items-center justify-center rounded-md font-sans text-chip leading-none transition-colors disabled:cursor-not-allowed disabled:opacity-50";
const BTN_SIZE = {
  toolbar: "h-8 px-3",
  row: "h-7 px-2",
} as const;
const BTN_SKIN: Record<ButtonVariant, string> = {
  primary:
    "border border-accent-emphasis bg-accent-emphasis text-white hover:bg-accent hover:text-canvas",
  quiet:
    "border border-accent/60 bg-accent/15 text-accent hover:bg-accent/25 disabled:border-border disabled:bg-transparent disabled:text-fg-subtle disabled:opacity-100",
  secondary:
    "border border-border bg-transparent text-fg-muted hover:border-fg-muted hover:text-fg",
  danger: "border border-danger/60 bg-danger/20 text-danger hover:bg-danger/30",
  warn: "border border-attention/60 bg-attention/15 text-attention hover:bg-attention/25",
  ghost:
    "border border-transparent bg-transparent text-fg-muted hover:border-border hover:bg-surface hover:text-fg",
  dangerGhost:
    "border border-border bg-transparent text-fg-muted hover:border-danger/60 hover:text-danger",
  warnGhost:
    "border border-border-muted bg-transparent text-fg-muted hover:border-attention/60 hover:text-attention",
};

export function Button({
  variant = "secondary",
  size = "row",
  className,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: "toolbar" | "row";
}) {
  return (
    <button
      type={type}
      className={`${BTN_BASE} ${BTN_SIZE[size]} ${BTN_SKIN[variant]}${className ? ` ${className}` : ""}`}
      {...props}
    />
  );
}

/** Ordered by urgency, matching the bucket order in `domain.ts`. */
export const BUCKET_TONE: Record<BucketId, { bar: string; dot: string }> = {
  1: { bar: "bg-attention", dot: "bg-attention" },
  2: { bar: "bg-severe", dot: "bg-severe" },
  3: { bar: "bg-success", dot: "bg-success" },
  4: { bar: "bg-danger", dot: "bg-danger" },
  5: { bar: "bg-accent", dot: "bg-accent" },
  6: { bar: "bg-fg-muted", dot: "bg-fg-muted" },
  7: { bar: "bg-fg-subtle", dot: "bg-fg-subtle" },
};

/** `null` means "say nothing" — the state carries no information worth pixels. */
export function verdictBadge(v: Verdict): { tone: Tone; text: string } | null {
  if (v === "approved") return { tone: "good", text: "approved" };
  if (v === "changes-requested") return { tone: "bad", text: "changes requested" };
  if (v === "awaiting-review") return { tone: "mute", text: "awaiting review" };
  return null;
}

export function checksBadge(c: Checks): { tone: Tone; text: string } | null {
  if (c === "failing") return { tone: "bad", text: "ci failing" };
  if (c === "pending") return { tone: "warn", text: "ci running" };
  if (c === "success") return { tone: "good", text: "ci green" };
  // "none" is the overwhelming majority. Silence.
  return null;
}

export function mergeBadge(m: MergeState): { tone: Tone; text: string } | null {
  // "clean" is the expected state and "unknown" is an absence of knowledge.
  return m === "conflicted" ? { tone: "bad", text: "conflicted" } : null;
}

export function providerLabel(provider: string): string {
  return provider === "gitlab" ? "gl" : "gh";
}

/** A table number. One size; a zero is muted, never shrunk. */
export function Num({ value }: { value: number }) {
  return <span className={value === 0 ? "text-fg-subtle" : "text-fg"}>{value}</span>;
}

/**
 * A forge path as one line of type. Prefix and leaf share a size; colour
 * marks the informative end. Truncation eats the prefix first so
 * `kesh-back` never becomes `kesh-b…`.
 */
export function RepoPath({
  path,
  className = "text-body",
}: {
  path: string;
  className?: string;
}) {
  const cut = path.lastIndexOf("/");
  const prefix = cut === -1 ? "" : path.slice(0, cut + 1);
  const leaf = cut === -1 ? path : path.slice(cut + 1);
  return (
    <span className={`flex min-w-0 shrink items-baseline font-mono ${className}`}>
      {prefix !== "" && (
        <span className="min-w-0 shrink truncate text-fg-muted">{prefix}</span>
      )}
      <span className="max-w-full shrink-0 truncate text-fg">{leaf}</span>
    </span>
  );
}
