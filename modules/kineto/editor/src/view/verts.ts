import type { Skeleton } from '../../../engine/core/Skeleton';
import type { Slot } from '../../../engine/core/Slot';
import { slotVertexCount, slotVertices } from '../../../engine/render/geometry';

const scratch = new Map<number, Float32Array>();

/** World vertices of a slot's attachment in a reused buffer (valid until the next call with the same size). */
export function verts(sk: Skeleton, slot: Slot): Float32Array | null {
  const n = slotVertexCount(slot);
  if (!n) return null;
  let buf = scratch.get(n);
  if (!buf) scratch.set(n, (buf = new Float32Array(n)));
  return slotVertices(sk, slot, buf);
}

export const QUAD = [0, 1, 2, 2, 3, 0];

/** World tip of a bone (end of its length along its x axis). */
export function tip(b: { appliedPose: { worldX: number; worldY: number; a: number; c: number }; data: { length: number } }) {
  const w = b.appliedPose, l = b.data.length;
  return [w.worldX + w.a * l, w.worldY + w.c * l] as const;
}
