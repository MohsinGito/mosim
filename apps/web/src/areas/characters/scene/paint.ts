import { boxOffset, localPoint, pieceRect, type ScenePiece } from "./scene";

type Pt = [number, number];

/*
 * Editing a piece's picture right on the Scene canvas: where a canvas point falls in the piece's
 * picture, and how far the piece moves once its picture is trimmed to what's drawn (so nothing
 * shifts on the canvas).
 */

/** Canvas point (`x`, `y`) → the piece's picture pixels (its turn, size and mirror undone). */
export function toPicture(p: ScenePiece, natural: Pt, x: number, y: number): Pt {
  const { u, v } = localPoint(pieceRect(p, natural), x, y);
  return [u * natural[0], v * natural[1]];
}

/**
 * How far (canvas pixels) the piece moves when its `natural`-sized picture is cut down to `box`
 * (picture pixels), so what's drawn stays where it was.
 */
export function trimShift(
  p: ScenePiece,
  natural: Pt,
  box: { x: number; y: number; w: number; h: number },
): Pt {
  const s = p.scale ?? 1;
  const lx = (box.x + box.w / 2 - natural[0] / 2) * s;
  const ly = (box.y + box.h / 2 - natural[1] / 2) * s;
  return boxOffset({ rotate: p.rotate ?? 0, flip: p.flip === true }, lx, ly);
}
