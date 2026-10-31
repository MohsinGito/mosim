import { VertexAttachment } from '../core/attachments/Attachment';
import { MeshAttachment } from '../core/attachments/MeshAttachment';
import { PointAttachment } from '../core/attachments/PointAttachment';
import { RegionAttachment } from '../core/attachments/RegionAttachment';
import type { Skeleton } from '../core/Skeleton';
import type { Slot } from '../core/Slot';

/** How many floats `slotVertices` writes for the slot's applied attachment (0 when nothing has a shape). */
export function slotVertexCount(slot: Slot): number {
  const att = slot.appliedPose.attachment;
  if (att instanceof RegionAttachment) return 8;
  if (att instanceof PointAttachment) return 2;
  if (att instanceof VertexAttachment) return att.worldVerticesLength;
  return 0;
}

/**
 * World x,y pairs of the slot's applied attachment: region quad, mesh (with deform), clipping, bounding box,
 * path control points or point. Reuses `out` when it has the exact length. Call after updateWorldTransform.
 */
export function slotVertices(skeleton: Skeleton, slot: Slot, out?: Float32Array): Float32Array | null {
  const n = slotVertexCount(slot);
  if (!n) return null;
  const v = out && out.length === n ? out : new Float32Array(n);
  const pose = slot.appliedPose, att = pose.attachment;
  if (att instanceof RegionAttachment) att.computeWorldVertices(slot, att.getOffsets(pose), v, 0, 2);
  else if (att instanceof PointAttachment) {
    const b = slot.bone.appliedPose;
    v[0] = att.x * b.a + att.y * b.b + b.worldX;
    v[1] = att.x * b.c + att.y * b.d + b.worldY;
  } else if (att instanceof VertexAttachment) att.computeWorldVertices(skeleton, slot, 0, n, v, 0, 2);
  return v;
}

export interface MeshInfo { triangles: number[]; hullLength: number; edges: number[] }

/** Triangles (vertex indices), hull length (floats) and edges of the slot's mesh, or null when it shows no mesh. */
export function meshTriangles(slot: Slot): MeshInfo | null {
  const att = slot.appliedPose.attachment;
  if (!(att instanceof MeshAttachment)) return null;
  return { triangles: att.triangles, hullLength: att.hullLength, edges: att.edges };
}

/** World bounds of everything the skeleton shows, written into `out` as minX, minY, maxX, maxY. */
export function skeletonBounds(skeleton: Skeleton, out: Float32Array = new Float32Array(4)): Float32Array {
  out[0] = out[1] = Infinity;
  out[2] = out[3] = -Infinity;
  for (const slot of skeleton.drawOrder.appliedPose) {
    if (!slot.bone.active) continue;
    const att = slot.appliedPose.attachment;
    if (!(att instanceof RegionAttachment || att instanceof MeshAttachment)) continue;
    const v = slotVertices(skeleton, slot, scratch(slotVertexCount(slot)))!;
    for (let i = 0; i < v.length; i += 2) {
      if (v[i] < out[0]) out[0] = v[i];
      if (v[i] > out[2]) out[2] = v[i];
      if (v[i + 1] < out[1]) out[1] = v[i + 1];
      if (v[i + 1] > out[3]) out[3] = v[i + 1];
    }
  }
  return out;
}

const scratches = new Map<number, Float32Array>();
function scratch(n: number): Float32Array {
  let s = scratches.get(n);
  if (!s) scratches.set(n, (s = new Float32Array(n)));
  return s;
}
