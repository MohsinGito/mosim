import { MeshAttachment } from '../../../engine/core/attachments/MeshAttachment';
import { RegionAttachment } from '../../../engine/core/attachments/RegionAttachment';
import type { Bone } from '../../../engine/core/Bone';
import type { Skeleton } from '../../../engine/core/Skeleton';
import type { Slot } from '../../../engine/core/Slot';
import type { View2D } from './camera';
import { QUAD, tip, verts } from './verts';

const PICK_PX = 8;

/** Nearest visible bone within a few pixels of the screen point (joint or body), else null. */
export function pickBone(sk: Skeleton, v: View2D, sx: number, sy: number): Bone | null {
  let best: Bone | null = null, bestD = PICK_PX;
  for (let i = sk.bones.length - 1; i >= 0; i--) {
    const b = sk.bones[i];
    if (!b.active) continue;
    const [x0, y0] = v.toScreen(b.appliedPose.worldX, b.appliedPose.worldY);
    const [tx, ty] = tip(b);
    const [x1, y1] = v.toScreen(tx, ty);
    const d = segDist(sx, sy, x0, y0, x1, y1);
    if (d < bestD) { bestD = d; best = b; }
  }
  return best;
}

export function segDist(px: number, py: number, x0: number, y0: number, x1: number, y1: number) {
  const dx = x1 - x0, dy = y1 - y0, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / l)) : 0;
  return Math.hypot(px - (x0 + dx * t), py - (y0 + dy * t));
}

/** Topmost drawn slot whose region or mesh covers the world point. */
export function pickSlot(sk: Skeleton, wx: number, wy: number): Slot | null {
  const order = sk.drawOrder.appliedPose;
  for (let s = order.length - 1; s >= 0; s--) {
    const slot = order[s], att = slot.appliedPose.attachment;
    if (!slot.bone.active || slot.appliedPose.color.a <= 0) continue;
    const tris = att instanceof RegionAttachment ? QUAD : att instanceof MeshAttachment ? att.triangles : null;
    if (!tris) continue;
    const P = verts(sk, slot);
    if (!P) continue;
    for (let i = 0; i < tris.length; i += 3) {
      const a = tris[i] * 2, b = tris[i + 1] * 2, c = tris[i + 2] * 2;
      if (inTri(wx, wy, P[a], P[a + 1], P[b], P[b + 1], P[c], P[c + 1])) return slot;
    }
  }
  return null;
}

function inTri(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  const s1 = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
  const s2 = (cx - bx) * (py - by) - (cy - by) * (px - bx);
  const s3 = (ax - cx) * (py - cy) - (ay - cy) * (px - cx);
  return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
}
