import { BoundingBoxAttachment } from '../../../engine/core/attachments/BoundingBoxAttachment';
import { ClippingAttachment } from '../../../engine/core/attachments/ClippingAttachment';
import { MeshAttachment } from '../../../engine/core/attachments/MeshAttachment';
import { PathAttachment } from '../../../engine/core/attachments/PathAttachment';
import { PointAttachment } from '../../../engine/core/attachments/PointAttachment';
import { RegionAttachment } from '../../../engine/core/attachments/RegionAttachment';
import type { Skeleton } from '../../../engine/core/Skeleton';
import type { Slot } from '../../../engine/core/Slot';
import type { View2D } from './camera';
import type { DebugFlags } from './debug';
import { SEL } from './overlay-bones';
import { verts } from './verts';

const C = { region: '#4aa8ff99', hull: '#ff9f43cc', tri: '#ffffff40', bounds: '#4ce07acc', path: '#ff7ad9', clip: '#c27bffdd', point: '#7cf06b' };

type Ctx = CanvasRenderingContext2D;

function poly(ctx: Ctx, v: View2D, P: Float32Array, n: number, close: boolean) {
  ctx.beginPath();
  for (let i = 0; i < n; i += 2) {
    const [x, y] = v.toScreen(P[i], P[i + 1]);
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  if (close) ctx.closePath();
}

/** Attachment outlines picked in the View menu; the selected slot is always outlined. */
export function drawShapes(ctx: Ctx, v: View2D, sk: Skeleton, f: DebugFlags, selected: Slot | null) {
  ctx.lineWidth = 1;
  for (const slot of sk.drawOrder.appliedPose) {
    if (!slot.bone.active) continue;
    const att = slot.appliedPose.attachment;
    if (!att) continue;
    const sel = slot === selected;
    if (att instanceof RegionAttachment && (f.regions || sel)) region(ctx, v, sk, slot, sel);
    else if (att instanceof MeshAttachment && (f.hull || f.triangles || sel)) mesh(ctx, v, sk, slot, att, f, sel);
    else if (att instanceof BoundingBoxAttachment && (f.bounds || sel)) outline(ctx, v, sk, slot, sel ? SEL : C.bounds, true);
    else if (att instanceof ClippingAttachment && (f.clipping || sel)) outline(ctx, v, sk, slot, sel ? SEL : C.clip, true);
    else if (att instanceof PathAttachment && (f.paths || sel)) path(ctx, v, sk, slot, att, sel);
    else if (att instanceof PointAttachment && (f.points || sel)) point(ctx, v, slot, att, sel);
  }
}

function region(ctx: Ctx, v: View2D, sk: Skeleton, slot: Slot, sel: boolean) {
  const P = verts(sk, slot);
  if (!P) return;
  ctx.strokeStyle = sel ? SEL : C.region;
  poly(ctx, v, P, 8, true);
  ctx.stroke();
}

function mesh(ctx: Ctx, v: View2D, sk: Skeleton, slot: Slot, att: MeshAttachment, f: DebugFlags, sel: boolean) {
  const P = verts(sk, slot);
  if (!P) return;
  if (f.triangles || sel) {
    ctx.strokeStyle = sel ? '#ffc93c66' : C.tri;
    const T = att.triangles;
    ctx.beginPath();
    for (let i = 0; i < T.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const [x, y] = v.toScreen(P[T[i + k] * 2], P[T[i + k] * 2 + 1]);
        if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.closePath();
    }
    ctx.stroke();
  }
  if (f.hull || sel) {
    ctx.strokeStyle = sel ? SEL : C.hull;
    poly(ctx, v, P, att.hullLength, true);
    ctx.stroke();
  }
}

function outline(ctx: Ctx, v: View2D, sk: Skeleton, slot: Slot, color: string, close: boolean) {
  const P = verts(sk, slot);
  if (!P) return;
  ctx.strokeStyle = color;
  ctx.fillStyle = color.slice(0, 7) + '18';
  poly(ctx, v, P, P.length, close);
  ctx.fill();
  ctx.stroke();
}

/** Path vertices are [in-handle, point, out-handle] per point; curves run point → out → next in → next point. */
function path(ctx: Ctx, v: View2D, sk: Skeleton, slot: Slot, att: PathAttachment, sel: boolean) {
  const P = verts(sk, slot);
  if (!P) return;
  const n = P.length / 6, s = (i: number) => v.toScreen(P[i], P[i + 1]);
  ctx.strokeStyle = sel ? SEL : C.path;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  const segs = att.closed ? n : n - 1;
  for (let k = 0; k < segs; k++) {
    const o = k * 6, nx = ((k + 1) % n) * 6;
    const [x0, y0] = s(o + 2), [c1x, c1y] = s(o + 4), [c2x, c2y] = s(nx), [x1, y1] = s(nx + 2);
    if (!k) ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, x1, y1);
  }
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#ff7ad966';
  for (let k = 0; k < n; k++) {
    const [ix, iy] = s(k * 6), [px, py] = s(k * 6 + 2), [ox, oy] = s(k * 6 + 4);
    ctx.beginPath(); ctx.moveTo(ix, iy); ctx.lineTo(px, py); ctx.lineTo(ox, oy); ctx.stroke();
    ctx.fillStyle = C.path;
    ctx.fillRect(px - 2.5, py - 2.5, 5, 5);
  }
}

function point(ctx: Ctx, v: View2D, slot: Slot, att: PointAttachment, sel: boolean) {
  const b = slot.bone.appliedPose;
  const wx = att.x * b.a + att.y * b.b + b.worldX, wy = att.x * b.c + att.y * b.d + b.worldY;
  const r = ((att.rotation * Math.PI) / 180);
  const dx = Math.cos(r) * b.a + Math.sin(r) * b.b, dy = Math.cos(r) * b.c + Math.sin(r) * b.d;
  const l = Math.hypot(dx, dy) || 1;
  const [x, y] = v.toScreen(wx, wy);
  ctx.strokeStyle = sel ? SEL : C.point;
  ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (dx / l) * 14, y - (dy / l) * 14); ctx.stroke();
}
