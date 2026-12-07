/** The theme tokens a sketch may paint with (`var(--iris)`), plus `currentColor` as `fg`. */
export const SKETCH_TOKENS = [
  "fg",
  "muted",
  "faint",
  "line-2",
  "surface-2",
  "accent",
  "iris",
  "iris-2",
  "ok",
  "warn",
  "bad",
  "info",
] as const;

export type SketchColors = Partial<Record<(typeof SKETCH_TOKENS)[number], string>>;

/**
 * An agent-drawn SVG as an `<img>` source. An image runs no scripts and loads nothing from
 * outside, so the markup needs no cleaning; it can't see the page's CSS either, so the theme
 * tokens it names (`var(--iris)`, `currentColor`) are filled with their values here. `null` when
 * it isn't an SVG.
 */
export function sketchSrc(markup: string, colors: SketchColors): string | null {
  const start = markup.search(/<svg[\s>]/i);
  if (start < 0) return null;
  let svg = markup
    .slice(start)
    .replace(/var\(\s*--([a-z0-9-]+)\s*(?:,\s*([^)]+))?\)/gi, (whole, name: string, fallback) => {
      const value = colors[name as keyof SketchColors];
      return value ?? (typeof fallback === "string" ? fallback.trim() : whole);
    })
    .replace(/currentColor/g, colors.fg ?? "#888");
  if (!/\sxmlns=/.test(svg.slice(0, svg.indexOf(">")))) {
    svg = svg.replace(/<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/** The theme's current token values, read from `<html>`. */
export function themeColors(): SketchColors {
  const style = getComputedStyle(document.documentElement);
  const out: SketchColors = {};
  for (const name of SKETCH_TOKENS) {
    const value = style.getPropertyValue(`--${name}`).trim();
    if (value) out[name] = value;
  }
  return out;
}
