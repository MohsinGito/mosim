import type { LayerSource } from "@/generated/LayerSource";

/*
 * Text and shape layers drawn into pictures (in the picture editor's worker): words wrapped,
 * fitted and bent in their box with the game's fonts, shapes filled and outlined. Drawn at
 * `scale` times the layer's size so they stay sharp when it is made bigger.
 */

export type TextSource = Extract<LayerSource, { kind: "text" }>;
export type ShapeSource = Extract<LayerSource, { kind: "shape" }>;
type Ctx = OffscreenCanvasRenderingContext2D;

const FALLBACK = `"Inter Variable", Inter, system-ui, sans-serif`;

function surface(w: number, h: number, scale: number): { c: OffscreenCanvas; x: Ctx } {
  const c = new OffscreenCanvas(
    Math.max(1, Math.ceil(w * scale)),
    Math.max(1, Math.ceil(h * scale)),
  );
  const x = c.getContext("2d") as Ctx | null;
  if (!x) throw new Error("no 2D canvas");
  x.scale(scale, scale);
  return { c, x };
}

const fontOf = (s: TextSource, size: number, family: string) =>
  `${s.italic ? "italic " : ""}${s.weight} ${size}px ${JSON.stringify(family)}, ${FALLBACK}`;

/** Words broken into lines no wider than `max` (a word wider than it gets its own line). */
export function wrap(measure: (t: string) => number, text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) {
      out.push("");
      continue;
    }
    let line = words[0] ?? "";
    for (const w of words.slice(1)) {
      const next = `${line} ${w}`;
      if (measure(next) <= max) line = next;
      else {
        out.push(line);
        line = w;
      }
    }
    out.push(line);
  }
  return out;
}

/** The letter size and lines that fit the box (the set size when it isn't fitted, or fits). */
export function fitText(
  measureAt: (size: number) => (t: string) => number,
  s: Pick<TextSource, "text" | "size" | "lineHeight" | "fit">,
  w: number,
  h: number,
): { size: number; lines: string[] } {
  const at = (size: number) => {
    const m = measureAt(size);
    const lines = wrap(m, s.text, w);
    const fits =
      lines.length * size * s.lineHeight <= h + 0.5 && lines.every((l) => m(l) <= w + 0.5);
    return { size, lines, fits };
  };
  const full = at(s.size);
  if (!s.fit || full.fits) return full;
  let lo = 1;
  let hi = s.size;
  let best = at(lo);
  for (let i = 0; i < 14 && hi - lo > 0.25; i++) {
    const mid = (lo + hi) / 2;
    const r = at(mid);
    if (r.fits) {
      best = r;
      lo = mid;
    } else hi = mid;
  }
  return best;
}

/** A text layer's words as a picture of its box. */
export function drawText(
  s: TextSource,
  w: number,
  h: number,
  scale: number,
  family: string,
): OffscreenCanvas {
  const { c, x } = surface(w, h, scale);
  const pad = s.outline ? s.outline.width : 0;
  const boxW = Math.max(1, w - pad * 2);
  const boxH = Math.max(1, h - pad * 2);
  x.letterSpacing = `${s.spacing}px`;
  const measureAt = (size: number) => {
    x.font = fontOf(s, size, family);
    return (t: string) => x.measureText(t).width;
  };
  const curved = Math.abs(s.curve) > 0.5 && !s.text.includes("\n");
  const { size, lines } = curved
    ? { size: s.size, lines: [s.text] }
    : fitText(measureAt, s, boxW, boxH);
  x.font = fontOf(s, size, family);
  x.textBaseline = "middle";
  const lineH = size * s.lineHeight;
  const top = (h - lineH * lines.length) / 2;
  const fill = (): string | CanvasGradient => {
    if (!s.gradient) return s.color;
    const g = x.createLinearGradient(0, top, 0, top + lineH * lines.length);
    g.addColorStop(0, s.color);
    g.addColorStop(1, s.gradient);
    return g;
  };
  const shadow = (on: boolean) => {
    const sh = s.shadow;
    if (on && sh) {
      // Shadows are in canvas pixels, not the drawing's.
      x.shadowColor = sh.color;
      x.shadowOffsetX = sh.x * scale;
      x.shadowOffsetY = sh.y * scale;
      x.shadowBlur = sh.blur * scale;
    } else {
      x.shadowColor = "transparent";
      x.shadowBlur = 0;
      x.shadowOffsetX = 0;
      x.shadowOffsetY = 0;
    }
  };
  /** Draws every glyph run once: outline (with the shadow) first, then the fill. */
  const passes = (draw: (mode: "stroke" | "fill") => void) => {
    if (s.outline && s.outline.width > 0) {
      x.lineJoin = "round";
      x.lineWidth = s.outline.width * 2;
      x.strokeStyle = s.outline.color;
      shadow(true);
      draw("stroke");
      shadow(false);
    } else shadow(true);
    x.fillStyle = fill();
    draw("fill");
    shadow(false);
  };

  if (curved) {
    const line = lines[0] ?? "";
    const total = Math.max(1, x.measureText(line).width);
    const theta = (Math.abs(s.curve) / 100) * Math.PI;
    const R = total / theta;
    const up = s.curve > 0;
    // The arc's middle sits in the middle of the box.
    const sag = R * (1 - Math.cos(theta / 2));
    const cy = up ? h / 2 + R - sag / 2 : h / 2 - R + sag / 2;
    x.textAlign = "center";
    passes((mode) => {
      let a = -theta / 2;
      for (const ch of line) {
        const cw = x.measureText(ch).width;
        const mid = a + cw / 2 / R;
        const px = w / 2 + R * Math.sin(mid);
        const py = up ? cy - R * Math.cos(mid) : cy + R * Math.cos(mid);
        x.save();
        x.translate(px, py);
        x.rotate(up ? mid : -mid);
        if (mode === "stroke") x.strokeText(ch, 0, 0);
        else x.fillText(ch, 0, 0);
        x.restore();
        a += cw / R;
      }
    });
    return c;
  }

  x.textAlign = s.align;
  const ax = s.align === "left" ? pad : s.align === "right" ? w - pad : w / 2;
  passes((mode) => {
    lines.forEach((l, i) => {
      const y = top + lineH * i + lineH / 2;
      if (mode === "stroke") x.strokeText(l, ax, y);
      else x.fillText(l, ax, y);
    });
  });
  return c;
}

function polygon(x: Ctx, n: number, cx: number, cy: number, rx: number, ry: number, inner = 1) {
  const points = inner < 1 ? n * 2 : n;
  for (let i = 0; i < points; i++) {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / points;
    const k = inner < 1 && i % 2 === 1 ? inner : 1;
    const px = cx + Math.cos(a) * rx * k;
    const py = cy + Math.sin(a) * ry * k;
    if (i === 0) x.moveTo(px, py);
    else x.lineTo(px, py);
  }
  x.closePath();
}

/** A shape layer as a picture of its box. */
export function drawShape(s: ShapeSource, w: number, h: number, scale: number): OffscreenCanvas {
  const { c, x } = surface(w, h, scale);
  const sw = s.stroke ? s.strokeWidth : 0;
  const i = sw / 2;
  x.lineWidth = sw;
  x.lineJoin = "round";
  x.lineCap = "round";
  if (s.stroke) x.strokeStyle = s.stroke;
  if (s.fill) {
    if (s.gradient) {
      const g = x.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, s.fill);
      g.addColorStop(1, s.gradient);
      x.fillStyle = g;
    } else x.fillStyle = s.fill;
  }
  x.beginPath();
  switch (s.shape) {
    case "rect":
      x.roundRect(i, i, Math.max(0, w - sw), Math.max(0, h - sw), Math.min(s.radius, w / 2, h / 2));
      break;
    case "ellipse":
      x.ellipse(
        w / 2,
        h / 2,
        Math.max(0, (w - sw) / 2),
        Math.max(0, (h - sw) / 2),
        0,
        0,
        Math.PI * 2,
      );
      break;
    case "polygon":
      polygon(x, s.sides, w / 2, h / 2, (w - sw) / 2, (h - sw) / 2);
      break;
    case "star":
      polygon(x, s.sides, w / 2, h / 2, (w - sw) / 2, (h - sw) / 2, s.inner);
      break;
    case "line":
    case "arrow": {
      const lw = Math.max(1, sw);
      const head = s.shape === "arrow" ? Math.min(w / 2, Math.max(lw * 3, h / 2)) : 0;
      x.lineWidth = lw;
      x.strokeStyle = s.stroke ?? s.fill ?? "#ffffff";
      x.moveTo(lw / 2, h / 2);
      x.lineTo(w - lw / 2 - head * 0.6, h / 2);
      x.stroke();
      if (head) {
        x.beginPath();
        x.moveTo(w, h / 2);
        x.lineTo(w - head, h / 2 - head * 0.6);
        x.lineTo(w - head, h / 2 + head * 0.6);
        x.closePath();
        x.fillStyle = s.stroke ?? s.fill ?? "#ffffff";
        x.fill();
      }
      return c;
    }
  }
  if (s.fill) x.fill();
  if (s.stroke && sw > 0) x.stroke();
  return c;
}
