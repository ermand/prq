import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MARK_BOWL, MARK_GLYPH, MARK_STEM, MARK_TILE } from "./mark";

/**
 * `favicon.svg` is fetched by a browser, so it carries literal hex and a tile
 * where the component carries Tailwind tokens and a tight box. That is the one
 * place the mark exists twice, and they are a geometry apart: a browser tab
 * showing a different `p` from the one in the nav is exactly the kind of drift
 * nobody goes looking for.
 *
 * `mark.tsx` owns the shape. This holds the file to it.
 */
const svg = readFileSync(join(import.meta.dirname, "../../public/favicon.svg"), "utf8");

const attrs = (tag: string): Record<string, string> => {
  const open = svg.match(new RegExp(`<${tag}\\b[^>]*>`));
  if (open === null) throw new Error(`favicon.svg has no <${tag}>`);
  const found: Record<string, string> = {};
  for (const match of open[0].matchAll(/([\w-]+)="([^"]*)"/g)) {
    // Both groups are unconditional in the pattern; the tuple type does not know.
    found[match[1]!] = match[2]!;
  }
  return found;
};

describe("the mark's two copies", () => {
  test("the file is the glyph on the tile it is constructed for", () => {
    expect(attrs("svg").viewBox).toBe(`0 0 ${MARK_TILE} ${MARK_TILE}`);
    const tile = attrs("rect");
    expect(tile.width).toBe(String(MARK_TILE));
    expect(tile.height).toBe(String(MARK_TILE));
    // Rounded, because a square dark tile in a tab strip reads as a hole.
    expect(Number(tile.rx)).toBeGreaterThan(0);
  });

  test("the bowl is the component's bowl", () => {
    expect(attrs("circle")).toMatchObject({
      cx: String(MARK_BOWL.cx),
      cy: String(MARK_BOWL.cy),
      r: String(MARK_BOWL.r),
      fill: "none",
      "stroke-width": String(MARK_BOWL.strokeWidth),
    });
  });

  test("the stem is the component's stem", () => {
    const stem = svg.match(/<rect x="[^>]*>/)?.[0] ?? "";
    for (const [key, value] of Object.entries(MARK_STEM)) {
      expect(stem, `stem carries ${key}="${value}"`).toContain(`${key}="${value}"`);
    }
  });

  test("the glyph box is the ink, with nothing spare", () => {
    // What lets the component drop the tile and still sit tight against the
    // word: the box is derived from the shapes, not guessed.
    expect(MARK_GLYPH.x).toBe(MARK_STEM.x);
    expect(MARK_GLYPH.y).toBe(MARK_STEM.y);
    expect(MARK_GLYPH.height).toBe(MARK_STEM.height);
    expect(MARK_GLYPH.x + MARK_GLYPH.width).toBe(
      MARK_BOWL.cx + MARK_BOWL.r + MARK_BOWL.strokeWidth / 2,
    );
  });

  test("the glyph sits inside the tile on every side", () => {
    expect(MARK_GLYPH.x).toBeGreaterThan(0);
    expect(MARK_GLYPH.y).toBeGreaterThan(0);
    expect(MARK_GLYPH.x + MARK_GLYPH.width).toBeLessThan(MARK_TILE);
    expect(MARK_GLYPH.y + MARK_GLYPH.height).toBeLessThan(MARK_TILE);
  });

  test("the bowl is drawn before the stem, so the join reads as a p", () => {
    // Order is load-bearing: with the stem first the accent stroke crosses over
    // it and the glyph reads as two shapes instead of one letter.
    expect(svg.indexOf("<circle")).toBeLessThan(svg.lastIndexOf("<rect"));
  });

  test("the palette is the interface's own", () => {
    const css = readFileSync(join(import.meta.dirname, "../styles.css"), "utf8");
    for (const token of ["canvas", "accent", "fg"]) {
      const declared = css.match(new RegExp(`--color-${token}:\\s*(#[0-9a-f]{6})`, "i"));
      expect(declared, `styles.css declares --color-${token}`).not.toBeNull();
      expect(svg.toLowerCase()).toContain(declared![1]!.toLowerCase());
    }
  });

  test("nothing in it needs a font, so it renders anywhere", () => {
    expect(svg).not.toContain("<text");
    expect(svg).not.toContain("font-family");
  });
});
