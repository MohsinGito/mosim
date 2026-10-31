import type { BonePose } from '../../../engine/core/BonePose';
import type { Animation, CurveKind, CurveTimeline } from '../../../engine/doc/data';
import { isCurve, setCurveKey } from './keys';

export type BoneChannel = 'rotate' | 'translate' | 'scale' | 'shear';
export type PoseLike = Pick<BonePose, 'x' | 'y' | 'rotation' | 'scaleX' | 'scaleY' | 'shearX' | 'shearY'>;

/** Doc animation by name. */
export function docAnimation(anims: Animation[], name: string | null) {
  return name ? anims.find((a) => a.name === name) ?? null : null;
}

/**
 * Keys a bone channel at `time` from a local pose, relative to the setup pose (timeline semantics).
 * Uses split x/y timelines when the animation already has them.
 */
export function keyBone(anim: Animation, bone: number, pose: PoseLike, setup: PoseLike, channel: BoneChannel, time: number) {
  if (channel === 'rotate') { setCurveKey(anim, 'rotate', bone, [pose.rotation - setup.rotation], time); return; }
  const pair: Record<Exclude<BoneChannel, 'rotate'>, [number, number]> = {
    translate: [pose.x - setup.x, pose.y - setup.y],
    scale: [setup.scaleX ? pose.scaleX / setup.scaleX : 1, setup.scaleY ? pose.scaleY / setup.scaleY : 1],
    shear: [pose.shearX - setup.shearX, pose.shearY - setup.shearY],
  };
  const [x, y] = pair[channel];
  const has = (k: CurveKind) => anim.timelines.some((t) => isCurve(t) && t.kind === k && (t as CurveTimeline).target === bone);
  if (has(`${channel}x` as CurveKind) || has(`${channel}y` as CurveKind)) {
    setCurveKey(anim, `${channel}x` as CurveKind, bone, [x], time);
    setCurveKey(anim, `${channel}y` as CurveKind, bone, [y], time);
  } else setCurveKey(anim, channel, bone, [x, y], time);
}

/** Channels that differ from the setup pose, so a full key only writes what moved. */
export function changedChannels(pose: PoseLike, setup: PoseLike): BoneChannel[] {
  const d = (a: number, b: number) => Math.abs(a - b) > 1e-4;
  const out: BoneChannel[] = [];
  if (d(pose.rotation, setup.rotation)) out.push('rotate');
  if (d(pose.x, setup.x) || d(pose.y, setup.y)) out.push('translate');
  if (d(pose.scaleX, setup.scaleX) || d(pose.scaleY, setup.scaleY)) out.push('scale');
  if (d(pose.shearX, setup.shearX) || d(pose.shearY, setup.shearY)) out.push('shear');
  return out;
}
