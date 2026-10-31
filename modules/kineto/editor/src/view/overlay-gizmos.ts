import { IkConstraint } from '../../../engine/core/IkConstraint';
import type { Skeleton } from '../../../engine/core/Skeleton';
import { TransformConstraint } from '../../../engine/core/TransformConstraint';
import type { View2D } from './camera';
import { SEL } from './overlay-bones';
import { tip } from './verts';

const IK = '#ff7ad9', TRANSFORM = '#5fd3ff', PHYSICS = '#3fe0c5';
type Ctx = CanvasRenderingContext2D;

function cross(ctx: Ctx, x: number, y: number, r: number) {
  ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x - r - 4, y); ctx.lineTo(x + r + 4, y); ctx.moveTo(x, y - r - 4); ctx.lineTo(x, y + r + 4); ctx.stroke();
}

/** IK targets and chains, transform constraint links. `selected` names a constraint to highlight. */
export function drawConstraints(ctx: Ctx, v: View2D, sk: Skeleton, selected: string | null) {
  ctx.lineWidth = 1.25;
  for (const c of sk.constraints) {
    if (!c.active) continue;
    const sel = c.data.name === selected;
    if (c instanceof IkConstraint) {
      if (!sel && c.appliedPose.mix <= 0) continue;
      const end = c.bones[c.bones.length - 1].bone;
      const [ex, ey] = tip(end);
      const t = c.target.appliedPose;
      const [sx, sy] = v.toScreen(ex, ey), [tx, ty] = v.toScreen(t.worldX, t.worldY);
      ctx.strokeStyle = sel ? SEL : IK;
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(tx, ty); ctx.stroke();
      ctx.setLineDash([]);
      cross(ctx, tx, ty, sel ? 8 : 6);
    } else if (c instanceof TransformConstraint) {
      const m = c.appliedPose;
      if (!sel && m.mixRotate + m.mixX + m.mixY + m.mixScaleX + m.mixScaleY + m.mixShearY <= 0) continue;
      const s = c.source.appliedPose;
      const [sx, sy] = v.toScreen(s.worldX, s.worldY);
      ctx.strokeStyle = sel ? SEL : TRANSFORM;
      ctx.setLineDash([2, 3]);
      for (const b of c.bones) {
        const w = b.bone.appliedPose;
        const [bx, by] = v.toScreen(w.worldX, w.worldY);
        ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(bx, by); ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.strokeRect(sx - 5, sy - 5, 10, 10);
    }
  }
}

/** Physics bones: a ring at the joint and a spring towards the tip. */
export function drawPhysics(ctx: Ctx, v: View2D, sk: Skeleton, selected: string | null) {
  ctx.lineWidth = 1.25;
  for (const p of sk.physics) {
    if (!p.active) continue;
    const b = p.bone.bone;
    const w = b.appliedPose;
    const [x, y] = v.toScreen(w.worldX, w.worldY);
    const [twx, twy] = tip(b);
    const [tx, ty] = v.toScreen(twx, twy);
    ctx.strokeStyle = p.data.name === selected ? SEL : PHYSICS;
    ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.stroke();
    const len = Math.hypot(tx - x, ty - y);
    if (len < 8) continue;
    const ux = (tx - x) / len, uy = (ty - y) / len, coils = 6;
    ctx.beginPath();
    ctx.moveTo(x + ux * 6, y + uy * 6);
    for (let i = 1; i <= coils * 2; i++) {
      const k = 6 + ((len - 12) * i) / (coils * 2), side = i % 2 ? 4 : -4;
      ctx.lineTo(x + ux * k - uy * side, y + uy * k + ux * side);
    }
    ctx.lineTo(tx, ty);
    ctx.stroke();
  }
}

