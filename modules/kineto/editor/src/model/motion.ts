import type { Animation, Timeline } from '../../../engine/doc/data';
import type { App, KeyRef } from './app';
import { editFrames, isCurve, removeEmpty, timesOf } from './keys';
import { changedChannels, keyBone } from './keying';

/** How a key moves into the next one, in plain words. Bezier handles are relative to the segment. */
export const EASES: [string, string, number[] | 'linear' | 'stepped'][] = [
  ['Smooth', 'Eases out of the key and into the next', [0.42, 0, 0.58, 1]],
  ['Linear', 'Constant speed', 'linear'],
  ['Snappy', 'Fast start, soft landing', [0, 0, 0.2, 1]],
  ['Bouncy', 'Overshoots, then settles', [0.34, 1.56, 0.64, 1]],
  ['Hold', 'Holds still, then jumps to the next key', 'stepped'],
];

/** Sets the curve leaving each selected key. Keys at the end of their timeline have no curve. */
export function applyEase(app: App, refs: KeyRef[], ease: number[] | 'linear' | 'stepped') {
  const anim = app.docAnim();
  if (!anim || !refs.length) return;
  app.session.checkpoint();
  for (const { tl, i } of refs) {
    if (tl.kind === 'deform') {
      if (i + 1 >= tl.times.length) continue;
      const t0 = tl.times[i], span = tl.times[i + 1] - t0;
      tl.curves[i] = typeof ease === 'string' ? ease : [t0 + ease[0] * span, ease[1], t0 + ease[2] * span, ease[3]];
      continue;
    }
    if (!isCurve(tl) || i + 1 >= tl.times.length) continue;
    if (typeof ease === 'string') { tl.curves[i] = ease; continue; }
    const t0 = tl.times[i], t1 = tl.times[i + 1], c: number[] = [];
    for (let v = 0; v < tl.stride; v++) {
      const a = tl.values[i * tl.stride + v], b = tl.values[(i + 1) * tl.stride + v];
      c.push(t0 + ease[0] * (t1 - t0), a + ease[1] * (b - a), t0 + ease[2] * (t1 - t0), a + ease[3] * (b - a));
    }
    tl.curves[i] = c;
  }
  app.edited(true, 'keys');
}

/** Stretches every key in the clip so it lasts `factor` times as long (0.5 = twice as fast). */
export function retime(anim: Animation, factor: number) {
  for (const tl of anim.timelines) editFrames(tl, (frames) => { for (const f of frames) f.time *= factor; });
}

export function lastKeyTime(anim: Animation) {
  let end = 0;
  for (const tl of anim.timelines) for (const t of timesOf(tl)) end = Math.max(end, t);
  return end;
}

/** Sorted unique key times in the clip, or only the given timelines. */
export function keyTimes(anim: Animation, tls: Timeline[] = anim.timelines) {
  const out: number[] = [];
  for (const tl of tls) for (const t of timesOf(tl)) if (!out.some((x) => Math.abs(x - t) < 1e-4)) out.push(t);
  return out.sort((a, b) => a - b);
}

/** Timelines that move one bone. */
export function boneTimelines(anim: Animation, bone: number) {
  return anim.timelines.filter((t) => isCurve(t) && t.target === bone && /^(rotate|translate|scale|shear)/.test(t.kind));
}

/** Jumps the playhead to the previous (-1) or next (+1) key, wrapping around. */
export function jumpKey(app: App, dir: -1 | 1) {
  const anim = app.docAnim();
  if (!anim) return;
  const p = app.player, bone = app.selectedBone();
  const own = bone ? boneTimelines(anim, bone.data.index) : [];
  const times = keyTimes(anim, own.length ? own : anim.timelines);
  if (!times.length) return;
  const now = p.time;
  const t = dir > 0 ? times.find((x) => x > now + 1e-4) ?? times[0] : [...times].reverse().find((x) => x < now - 1e-4) ?? times[times.length - 1];
  p.playing = false;
  p.seek(t);
  app.emit('time', 'play');
}

/** Keys the selected bone back to its rest (setup) pose at the playhead. */
export function resetBone(app: App) {
  const anim = app.docAnim(), bone = app.selectedBone();
  if (!anim || !bone) return;
  const setup = bone.data.setupPose, p = app.player;
  const channels = changedChannels(bone.pose, setup);
  if (!channels.length) return;
  app.session.checkpoint();
  for (const ch of channels) keyBone(anim, bone.data.index, setup, setup, ch, p.snap(p.time));
  app.edited(true, 'keys');
}

/** Removes every key of the selected bone in this clip. */
export function clearBone(app: App) {
  const anim = app.docAnim(), bone = app.selectedBone();
  if (!anim || !bone) return;
  const tls = boneTimelines(anim, bone.data.index);
  if (!tls.length) return;
  app.session.checkpoint();
  anim.timelines = anim.timelines.filter((t) => !tls.includes(t));
  removeEmpty(anim);
  app.selectedKeys = [];
  app.edited(true, 'keys');
}
