import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MixFrom } from '../../engine/core/animation/MixFrom';
import { Physics } from '../../engine/core/Physics';
import type { Animation, Curve, SkeletonData } from '../../engine/doc/data';
import { runtimeData, setupSkeleton } from '../lib/runtime';
import { compileMotion } from './compile';
import { boneRef, chainRef, rolesOf } from './resolve';
import type { MotionSpec, Pose, Swaps } from './spec';

const PASSES = new Set(['overlap', 'wave', 'squash', 'settle', 'shake', 'drift']);

/** The character's shared poses: `<dir>/poses.json`, or none. */
export function loadLibrary(dir: string): Record<string, Pose> {
  const f = join(dir, 'poses.json');
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {};
}

/** Key poses only, each held until the next: no eases, no passes. For judging timing. */
export function blockingAnimation(data: SkeletonData, dir: string, name: string): Animation | null {
  const f = join(dir, 'motions', `${name}.json`);
  if (!existsSync(f)) return null;
  const spec = JSON.parse(readFileSync(f, 'utf8')) as MotionSpec;
  spec.name ??= name;
  const plain = (p: Pose) => Object.fromEntries(Object.entries(p).map(([r, v]) => [r, r === '$swap' ? v : Object.fromEntries(Object.entries(v).map(([c, x]) => [c, Array.isArray(x) ? x[0] : x]))])) as Pose;
  const poses = Object.fromEntries(Object.entries({ ...loadLibrary(dir), ...spec.poses }).map(([n, p]) => [n, plain(p)]));
  return compileMotion(structuredClone(data), {
    ...spec, poses,
    keys: spec.keys.map((k) => ({ ...k, ease: 'stepped' as const })),
    layers: (spec.layers ?? []).filter((l) => !PASSES.has(l.type)),
  });
}

/** Every curve stepped: the fallback blocking view for animations with no motion spec. */
export function steppedCopy(anim: Animation): Animation {
  return { ...anim, timelines: anim.timelines.map((t) => ('curves' in t ? { ...t, curves: t.curves.map((): Curve => 'stepped') } : t)) };
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** The pose at a frame of an animation (or the setup pose), relative to setup, by bone name. */
export function capturePose(data: SkeletonData, anim: Animation | null, frame: number, only: string[]): Pose {
  const rt = runtimeData(data);
  const sk = setupSkeleton(rt, Physics.none);
  const t = frame / (data.fps || 30);
  if (anim) rt.findAnimation(anim.name)!.apply(sk, t, t, false, null, 1, MixFrom.setup, false, false, false);
  const roles = rolesOf(data);
  const keep = only.length ? new Set(only.flatMap((r) => (r.startsWith('@') && !r.includes('[') && Array.isArray(roles[r.slice(1)]) ? chainRef(data, roles, [r]) : [boneRef(data, roles, r)]))) : null;
  const pose: Pose = {};
  for (const bone of sk.bones) {
    if (bone.data.index === 0 || (keep && !keep.has(bone.data.index))) continue;
    const b = bone.pose, d = bone.data.setupPose, name = bone.data.name;
    const ch = {
      rotate: r2(((((b.rotation - d.rotation + 180) % 360) + 360) % 360) - 180),
      x: r2(b.x - d.x), y: r2(b.y - d.y),
      sx: r2(d.scaleX ? b.scaleX / d.scaleX : 1), sy: r2(d.scaleY ? b.scaleY / d.scaleY : 1),
      shx: r2(b.shearX - d.shearX), shy: r2(b.shearY - d.shearY),
    };
    const vals = Object.fromEntries(Object.entries(ch).filter(([c, v]) => (c === 'sx' || c === 'sy' ? v !== 1 : v !== 0)));
    if (Object.keys(vals).length) pose[name] = vals;
  }
  const swaps: Swaps = {};
  for (const s of sk.slots) {
    if (keep && !keep.has(s.bone.data.index)) continue;
    const now = s.pose.attachment?.name ?? null;
    if (now !== s.data.attachmentName) swaps[s.data.name] = now;
  }
  if (Object.keys(swaps).length) (pose as Record<string, unknown>).$swap = swaps;
  return pose;
}
