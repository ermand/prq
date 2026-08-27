/**
 * The prq mark: a mono lowercase `p`, stem in the foreground colour and bowl in
 * the accent.
 *
 * It is the wordmark's first letter drawn the way the interface draws everything
 * — flat terminals, one stroke weight, the palette's own two colours — rather
 * than a picture of a pull request. It had to survive a 16px tab strip, and
 * shapes that survive 16px are large and few. Two of them.
 *
 * The bowl is drawn *before* the stem so the stem stays a clean bar where the
 * two meet, which is how the join reads as a `p` rather than as `l` beside `o`.
 *
 * **No tile here.** `web/public/favicon.svg` wraps this glyph in a rounded
 * `#0d1117` tile because a tab strip and a home screen need an opaque edge to
 * sit in. In the app the tile would be the canvas colour on the canvas — dead
 * pixels that push the glyph 4px away from the word beside it and make the
 * lockup read loose. So the component is the glyph on a tight box and nothing
 * else, and `MARK_GLYPH` is where the two agree; `mark.test.ts` parses the file
 * and holds it to these numbers.
 */

/** The tile the file draws, and the grid both are constructed on. */
export const MARK_TILE = 32;

/**
 * The glyph's extents within that grid — stem's left edge to the bowl's outer
 * right, stem's top to the descender. Tighter than the tile on every side, so
 * this doubles as the component's `viewBox`.
 */
export const MARK_GLYPH = { x: 7, y: 5.5, width: 17.625, height: 21 } as const;

/** Stem and bowl, shared verbatim with `favicon.svg`. */
export const MARK_STEM = { x: 7, y: 5.5, width: 4.75, height: 21, rx: 2.375 } as const;
export const MARK_BOWL = { cx: 16.75, cy: 13.5, r: 5.5, strokeWidth: 4.75 } as const;

interface MarkProps {
  /** Rendered height in px; the width follows the glyph's proportions. */
  size?: number;
  className?: string;
}

export function Mark({ size = 16, className }: MarkProps) {
  return (
    <svg
      height={size}
      width={(size * MARK_GLYPH.width) / MARK_GLYPH.height}
      viewBox={`${MARK_GLYPH.x} ${MARK_GLYPH.y} ${MARK_GLYPH.width} ${MARK_GLYPH.height}`}
      // Decorative: every place it appears sits beside the word `prq`, so
      // announcing it would read the name twice.
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <circle
        cx={MARK_BOWL.cx}
        cy={MARK_BOWL.cy}
        r={MARK_BOWL.r}
        fill="none"
        strokeWidth={MARK_BOWL.strokeWidth}
        className="stroke-accent"
      />
      <rect
        x={MARK_STEM.x}
        y={MARK_STEM.y}
        width={MARK_STEM.width}
        height={MARK_STEM.height}
        rx={MARK_STEM.rx}
        className="fill-fg"
      />
    </svg>
  );
}
