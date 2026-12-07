import type { CommentPicture } from "@/generated/CommentPicture";
import { type Box, isSpot, type Pt } from "./model";

/**
 * Pictures of what a comment is on (doc 33): the agent sees what the user saw. Taken from the
 * desktop app's own window as the user starts drawing (a moving game is caught at that moment),
 * then made into one picture: the whole view with the box drawn on it, and a close-up of the box
 * beside it.
 */

/** Longest side of the whole view in the picture (the close-up sits beside it). */
const VIEW_MAX = 1100;
/** The close-up's shortest side is at least this (small boxes are enlarged)… */
const CLOSE_MIN = 400;
/** …and its longest at most this. */
const CLOSE_MAX = 1000;
/** Room around the box in the close-up, as a share of its larger side. */
const PAD = 0.25;
/** A spot's close-up covers this many view pixels each side of it. */
const SPOT_HALF = 90;
/** The box as drawn on the pictures: a red the agent is told about, on any game's colours. */
const BOX_COLOR = "rgb(255, 40, 40)";

/** Two frames: whatever was just changed on screen has been drawn. */
function nextPaint(): Promise<void> {
  return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
}

/** A shot of a view: the picture, and the part of the view it shows (in the view's CSS px). */
export interface Shot {
  url: string;
  seen: Box;
}

/**
 * The part of an element the user can see: inside the window and inside every ancestor that
 * clips (a zoomed stage is often bigger than its panel), in the window's CSS px.
 */
export function visibleRect(el: HTMLElement): DOMRect | null {
  const r = el.getBoundingClientRect();
  let x0 = Math.max(r.left, 0);
  let y0 = Math.max(r.top, 0);
  let x1 = Math.min(r.right, window.innerWidth);
  let y1 = Math.min(r.bottom, window.innerHeight);
  for (let p = el.parentElement; p; p = p.parentElement) {
    const style = getComputedStyle(p);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const c = p.getBoundingClientRect();
    x0 = Math.max(x0, c.left);
    y0 = Math.max(y0, c.top);
    x1 = Math.min(x1, c.right);
    y1 = Math.min(y1, c.bottom);
  }
  return x1 - x0 >= 1 && y1 - y0 >= 1 ? new DOMRect(x0, y0, x1 - x0, y1 - y0) : null;
}

/**
 * A picture of what the user sees of an element, with `hide` (the comment layer) out of it;
 * `null` when none can be taken.
 */
export async function takeShot(el: HTMLElement, hide?: HTMLElement): Promise<Shot | null> {
  if (!window.mosim?.capture) return null;
  const r = el.getBoundingClientRect();
  const v = visibleRect(el);
  if (!v) return null;
  const was = hide?.style.opacity;
  if (hide) hide.style.opacity = "0";
  try {
    await nextPaint();
    const url = await window.mosim.capture({ x: v.x, y: v.y, width: v.width, height: v.height });
    if (!url) return null;
    return { url, seen: { x: v.x - r.left, y: v.y - r.top, w: v.width, h: v.height } };
  } catch {
    return null;
  } finally {
    if (hide) hide.style.opacity = was ?? "";
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("picture didn't load"));
    img.src = src;
  });
}

/** JPEG quality: text and edges stay sharp, and two pictures stay well inside a message. */
const QUALITY = 0.9;

/** A canvas as a JPEG, base64, no `data:` prefix. */
function jpeg(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/jpeg", QUALITY).replace(/^data:image\/jpeg;base64,/, "");
}

/** The area a close-up shows, in view pixels: the box with room around it, kept on the view. */
export function closeArea(box: Box, size: Pt): Box {
  const pad = isSpot(box) ? SPOT_HALF : Math.max(24, PAD * Math.max(box.w, box.h));
  const x0 = Math.max(0, box.x - pad);
  const y0 = Math.max(0, box.y - pad);
  const x1 = Math.min(size[0], box.x + box.w + pad);
  const y1 = Math.min(size[1], box.y + box.h + pad);
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

/** How much to scale an area so its short side is at least `min` and its long side at most `max`. */
export function fitScale(w: number, h: number, min: number, max: number): number {
  const up = min / Math.min(w, h);
  const down = max / Math.max(w, h);
  return Math.min(Math.max(1, up), down);
}

/** A shot whose shape isn't the area asked for is of something else: better none than wrong. */
const SHAPE_SLACK = 0.03;

/**
 * The comment's pictures from a shot of its view (`box`, the comment's box in the view's CSS
 * px): `view`, what the user saw of the view with the box in red, and `close`, the box up close
 * with a thin outline. None when the shot doesn't match what was seen.
 */
export async function commentPictures(shot: Shot, box: Box): Promise<CommentPicture[]> {
  const img = await loadImage(shot.url);
  const { seen } = shot;
  const size: Pt = [seen.w, seen.h];
  if (Math.abs(img.width / img.height / (seen.w / seen.h) - 1) > SHAPE_SLACK) return [];
  // In the shot's own terms: from the seen part's top-left, in device pixels (2× on Retina).
  box = { ...box, x: box.x - seen.x, y: box.y - seen.y };
  const k = img.width / seen.w;
  const mark = (ctx: CanvasRenderingContext2D, b: Box, s: number, dashed: boolean) => {
    ctx.strokeStyle = BOX_COLOR;
    ctx.lineWidth = 3;
    ctx.setLineDash(dashed ? [8, 6] : []);
    if (isSpot(b)) {
      ctx.beginPath();
      ctx.arc(b.x * s, b.y * s, 14, 0, Math.PI * 2);
      ctx.stroke();
    } else ctx.strokeRect(b.x * s, b.y * s, b.w * s, b.h * s);
  };

  const viewScale = Math.min(1, VIEW_MAX / Math.max(img.width, img.height)) * k;
  const view = document.createElement("canvas");
  view.width = Math.round(size[0] * viewScale);
  view.height = Math.round(size[1] * viewScale);
  const vctx = view.getContext("2d");
  if (!vctx) return [];
  vctx.drawImage(img, 0, 0, view.width, view.height);
  mark(vctx, box, viewScale, false);

  const area = closeArea(box, size);
  const closeScale = fitScale(area.w * k, area.h * k, CLOSE_MIN, CLOSE_MAX) * k;
  const close = document.createElement("canvas");
  close.width = Math.round(area.w * closeScale);
  close.height = Math.round(area.h * closeScale);
  const cctx = close.getContext("2d");
  if (!cctx) return [{ name: "view", jpeg: jpeg(view) }];
  cctx.imageSmoothingQuality = "high";
  cctx.drawImage(
    img,
    area.x * k,
    area.y * k,
    area.w * k,
    area.h * k,
    0,
    0,
    close.width,
    close.height,
  );
  mark(cctx, { ...box, x: box.x - area.x, y: box.y - area.y }, closeScale, true);

  return [{ name: "shot", jpeg: jpeg(combine(view, close)) }];
}

/** Room between the two parts of the combined picture. */
const GAP = 16;

/**
 * The whole view and its close-up as one picture, so the agent opens one file a comment: side
 * by side for a tall view, the close-up under a wide one, scaled to the view's height (or
 * width).
 */
function combine(view: HTMLCanvasElement, close: HTMLCanvasElement): HTMLCanvasElement {
  const tall = view.height >= view.width;
  const s = tall
    ? Math.min(view.height / close.height, (1.2 * view.width) / close.width)
    : Math.min(view.width / close.width, (1.2 * view.height) / close.height);
  const cw = Math.round(close.width * s);
  const ch = Math.round(close.height * s);
  const out = document.createElement("canvas");
  out.width = tall ? view.width + GAP + cw : Math.max(view.width, cw);
  out.height = tall ? Math.max(view.height, ch) : view.height + GAP + ch;
  const ctx = out.getContext("2d");
  if (!ctx) return view;
  ctx.fillStyle = "rgb(0, 0, 0)";
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(view, 0, 0);
  ctx.imageSmoothingQuality = "high";
  if (tall) ctx.drawImage(close, view.width + GAP, 0, cw, ch);
  else ctx.drawImage(close, 0, view.height + GAP, cw, ch);
  return out;
}
