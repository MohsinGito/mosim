export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Where the board sits in its viewport: a point on the board shows at `point * z + (x, y)`. Pure,
 * so panning, zooming and fitting are tested without a DOM.
 */
export interface View {
  x: number;
  y: number;
  z: number;
}

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 32;

const clamp = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

/** Zooms by `factor`, keeping the board point under (`px`, `py`) (viewport pixels) still. */
export function zoomAt(view: View, factor: number, px: number, py: number): View {
  const z = clamp(view.z * factor);
  const k = z / view.z;
  return { z, x: px - (px - view.x) * k, y: py - (py - view.y) * k };
}

/** The view that shows `box` whole and centred in a `w` × `h` viewport, at most `max` zoom. */
export function fitBox(box: Box, w: number, h: number, pad = 40, max = 1.5): View {
  const z = clamp(Math.min((w - pad * 2) / box.w, (h - pad * 2) / box.h, max));
  return { z, x: (w - box.w * z) / 2 - box.x * z, y: (h - box.h * z) / 2 - box.y * z };
}

/**
 * Whether a wheel event came from a mouse wheel rather than a trackpad: line or page steps, or a
 * big vertical-only step with no trackpad scroll just before it (`sinceTrackpad`, ms). A mouse
 * wheel zooms; a trackpad's two fingers pan and its pinch zooms.
 */
export function isMouseWheel(
  e: { deltaMode: number; deltaX: number; deltaY: number },
  sinceTrackpad: number,
): boolean {
  if (e.deltaMode !== 0) return true;
  return sinceTrackpad > 400 && e.deltaX === 0 && Math.abs(e.deltaY) >= 50;
}

/** Whether a wheel event looks like a trackpad's (small or sideways steps). */
export function looksLikeTrackpad(e: { deltaMode: number; deltaX: number; deltaY: number }) {
  return e.deltaMode === 0 && (e.deltaX !== 0 || (e.deltaY !== 0 && Math.abs(e.deltaY) < 50));
}
