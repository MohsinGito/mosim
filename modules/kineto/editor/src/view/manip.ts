import type { Bone } from '../../../engine/core/Bone';
import type { BonePose } from '../../../engine/core/BonePose';
import type { Skeleton } from '../../../engine/core/Skeleton';
import { Vector2 } from '../../../engine/core/Vector2';
import type { Axes, Tool } from '../model/app';
import type { BoneChannel, PoseLike } from '../model/keying';

export type LocalPose = PoseLike;

export const CHANNEL: Record<Exclude<Tool, 'pose'>, BoneChannel> = {
  rotate: 'rotate', translate: 'translate', scale: 'scale', shear: 'shear',
};

const tmp = new Vector2();

export function copyPose(p: BonePose): LocalPose {
  return { x: p.x, y: p.y, rotation: p.rotation, scaleX: p.scaleX, scaleY: p.scaleY, shearX: p.shearX, shearY: p.shearY };
}

export function writePose(to: LocalPose | BonePose, p: LocalPose) {
  to.x = p.x; to.y = p.y; to.rotation = p.rotation; to.scaleX = p.scaleX; to.scaleY = p.scaleY;
  to.shearX = p.shearX; to.shearY = p.shearY;
}

/** World point to the bone's parent space (skeleton space for the root). */
export function toParent(sk: Skeleton, bone: Bone, wx: number, wy: number): [number, number] {
  if (!bone.parent) return [(wx - sk.x) / (sk.scaleX || 1), (wy - sk.y) / (sk.scaleY || 1)];
  tmp.set(wx, wy);
  bone.parent.appliedPose.worldToLocal(tmp);
  return [tmp.x, tmp.y];
}

/** Unit x axis of the chosen transform space, in parent space, for Shift-constrained moves. */
function axisInParent(sk: Skeleton, bone: Bone, axes: Axes, start: LocalPose): [number, number] {
  if (axes === 'parent') return [1, 0];
  if (axes === 'local') {
    const r = (start.rotation * Math.PI) / 180;
    return [Math.cos(r), Math.sin(r)];
  }
  const [ox, oy] = toParent(sk, bone, 0, 0), [ax, ay] = toParent(sk, bone, 1, 0);
  const l = Math.hypot(ax - ox, ay - oy) || 1;
  return [(ax - ox) / l, (ay - oy) / l];
}

/** A drag of one bone with one tool, computed from the pose at mouse-down. */
export class Manip {
  readonly start: LocalPose;
  readonly pose: LocalPose;
  private readonly joint: [number, number];
  private readonly mouse: [number, number];
  private readonly mouseParent: [number, number];
  private readonly flip: number;

  constructor(
    private readonly sk: Skeleton, readonly bone: Bone, readonly tool: Exclude<Tool, 'pose'>, private readonly axes: Axes,
    from: BonePose, wx: number, wy: number,
  ) {
    this.start = copyPose(from);
    this.pose = copyPose(from);
    const w = bone.appliedPose;
    this.joint = [w.worldX, w.worldY];
    this.mouse = [wx, wy];
    this.mouseParent = toParent(sk, bone, wx, wy);
    const p = bone.parent?.appliedPose;
    const det = p ? p.a * p.d - p.b * p.c : sk.scaleX * sk.scaleY;
    this.flip = det < 0 ? -1 : 1;
  }

  get channel() { return CHANNEL[this.tool]; }

  private angleDelta(wx: number, wy: number) {
    const [jx, jy] = this.joint;
    const a0 = Math.atan2(this.mouse[1] - jy, this.mouse[0] - jx), a1 = Math.atan2(wy - jy, wx - jx);
    let d = ((a1 - a0) * 180) / Math.PI;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    return d * this.flip;
  }

  /** Updates `pose` for the mouse at world (wx, wy). Shift: constrain (axis / uniform / 15° steps). */
  update(wx: number, wy: number, shift: boolean) {
    const s = this.start, p = this.pose;
    writePose(p, s);
    if (this.tool === 'rotate' || this.tool === 'shear') {
      let d = this.angleDelta(wx, wy);
      if (shift) d = Math.round(d / 15) * 15;
      if (this.tool === 'rotate') p.rotation = s.rotation + d;
      else p.shearY = s.shearY + d;
    } else if (this.tool === 'translate') {
      const [lx, ly] = toParent(this.sk, this.bone, wx, wy);
      let dx = lx - this.mouseParent[0], dy = ly - this.mouseParent[1];
      if (shift) {
        const [ax, ay] = axisInParent(this.sk, this.bone, this.axes, s);
        const along = dx * ax + dy * ay, across = -dx * ay + dy * ax;
        if (Math.abs(along) >= Math.abs(across)) { dx = ax * along; dy = ay * along; }
        else { dx = -ay * across; dy = ax * across; }
      }
      p.x = s.x + dx;
      p.y = s.y + dy;
    } else {
      const [jx, jy] = this.joint;
      const d0 = Math.hypot(this.mouse[0] - jx, this.mouse[1] - jy) || 1;
      const k = Math.hypot(wx - jx, wy - jy) / d0;
      p.scaleX = s.scaleX * k;
      if (shift) p.scaleY = s.scaleY * k;
    }
  }
}
