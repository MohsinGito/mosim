/** Exact text widths from the browser's canvas, for text fit in real renderers. */
import type { Measure } from "./layout";
import { GLYPH_WIDTH } from "./layout";

let ctx: CanvasRenderingContext2D | null | undefined;

/** CSS generic families: they only work unquoted (`"system-ui"` is a missing font, not the keyword). */
const GENERIC = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);

/** A CSS font-family list for a kit font: named fonts quoted, generic keywords bare, then a fallback. */
export function fontStack(family: string | undefined, fallback = "sans-serif"): string {
  const f = family?.trim();
  if (!f) return fallback;
  return GENERIC.has(f.toLowerCase()) ? `${f}, ${fallback}` : `"${f}", ${fallback}`;
}

export const canvasMeasure: Measure = (text, size, font) => {
  if (ctx === undefined) {
    ctx =
      typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  }
  if (!ctx) return [...text].length * size * GLYPH_WIDTH;
  ctx.font = `${size}px ${fontStack(font)}`;
  return ctx.measureText(text).width;
};

/** Safe-area insets (top, right, bottom, left) in CSS pixels, from `env(safe-area-inset-*)`. */
export function readSafeArea(): [number, number, number, number] {
  if (typeof document === "undefined" || !document.body) return [0, 0, 0, 0];
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)";
  document.body.appendChild(probe);
  const cs = getComputedStyle(probe);
  const out: [number, number, number, number] = [
    Number.parseFloat(cs.paddingTop) || 0,
    Number.parseFloat(cs.paddingRight) || 0,
    Number.parseFloat(cs.paddingBottom) || 0,
    Number.parseFloat(cs.paddingLeft) || 0,
  ];
  probe.remove();
  return out;
}
