import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SkeletonData as RuntimeData } from '../engine/core/SkeletonData';
import type { Animation, SkeletonData } from '../engine/doc/data';
import type { Args } from './lib/args';
import { loadProject } from './lib/load';
import { project } from './lib/project';
import { sampleAnimation, type Sample } from './lib/sim';

export interface Issue { level: 'error' | 'warn'; check: string; frames?: [number, number]; bone?: string; detail: string }

export async function run(a: Args) {
  const [dir, ...names] = a.pos;
  const p = project(dir ?? '.');
  const loaded = await loadProject(a.str('json', p.json)!, a.str('atlas'));
  const data = loaded.data;
  const anims = names.length ? names.map((n) => data.animations.find((x) => x.name === n) ?? die(`No animation ${n}`)) : data.animations;
  const rt = loaded.runtime();
  const report: Record<string, Issue[]> = {};
  let errors = 0;
  for (const anim of anims) {
    const loops = ((data.extra.skeleton as any)?.kineto?.loops ?? {}) as Record<string, boolean>;
    const loop = a.has('loop') ? true : a.has('once') ? false : loops[anim.name] ?? !/death|die|hit|attack|jump|cast|shoot|intro|spawn|portal|land|win|victory/i.test(anim.name);
    const issues = lintAnimation(data, rt, anim, loop, a.num('fps', data.fps || 30));
    report[anim.name] = issues;
    errors += issues.filter((i) => i.level === 'error').length;
    console.log(`\n${anim.name} (${loop ? 'loop' : 'once'}): ${issues.length ? '' : 'clean'}`);
    for (const i of issues) console.log(`  ${i.level === 'error' ? 'ERROR' : 'warn '} ${i.check}${i.frames ? ` f${i.frames[0]}-${i.frames[1]}` : ''}${i.bone ? ` [${i.bone}]` : ''}: ${i.detail}`);
  }
  const out = join(p.dir, 'review');
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'lint.json'), JSON.stringify(report, null, 1));
  if (errors) process.exitCode = 1;
}

function die(msg: string): never { throw new Error(msg); }

/** `data` is the doc, `rt` its runtime data (same bone order). */
export function lintAnimation(data: SkeletonData, rt: RuntimeData, anim: Animation, loop: boolean, fps: number): Issue[] {
  const s = sampleAnimation(rt, anim.name, fps, { loop, draw: false });
  const issues: Issue[] = [];
  const size = Math.max(1, ...s.map((x) => Math.max(x.bounds.maxY - x.bounds.minY, x.bounds.maxX - x.bounds.minX)).filter(Number.isFinite));
  const physicsBones = new Set(data.physics.map((c) => c.bone));
  // Only bones that show something: control bones (IK targets) may jump unseen.
  const shown = new Set(data.slots.map((x) => x.bone));
  const moving = data.bones.map((_, i) => i).filter((i) => shown.has(i) && !physicsBones.has(i));
  const stillPx = (size * 0.01) / fps;
  const name = (i: number) => data.bones[i].name;

  // A bone that is hidden (no attachment or alpha 0) on either side of a step may jump unseen: fx resetting.
  const seenStep = (i: number, f: number) => s[f].seen[i] && s[f - 1].seen[i];
  const step = (i: number, f: number) => Math.hypot(s[f].tips[i][0] - s[f - 1].tips[i][0], s[f].tips[i][1] - s[f - 1].tips[i][1]);
  const accel = (i: number, f: number) => {
    const a = s[f].tips[i], b = s[f - 1].tips[i], c = s[f - 2].tips[i];
    return Math.hypot(a[0] - 2 * b[0] + c[0], a[1] - 2 * b[1] + c[1]);
  };
  const typicalAccel = (i: number) => {
    const acc: number[] = [];
    for (let f = 2; f < s.length; f++) acc.push(accel(i, f));
    acc.sort((x, y) => x - y);
    return acc[Math.floor(acc.length * 0.9)] ?? 0;
  };

  if (loop && s.length > 3) {
    const a0 = s[0], a1 = s[s.length - 1];
    let worst = 0, who = -1;
    for (const i of moving) {
      const d = Math.hypot(a0.tips[i][0] - a1.tips[i][0], a0.tips[i][1] - a1.tips[i][1]);
      if (d > worst) { worst = d; who = i; }
    }
    if (worst > size * 0.004) issues.push({ level: 'error', check: 'loop-seam', bone: name(who), detail: `end pose is ${worst.toFixed(1)}px from the start: visible pop when it loops` });
    // Velocity across the seam vs inside the loop: last step -> first step.
    for (const i of moving) {
      const n = s.length - 1;
      if (!seenStep(i, n) || !seenStep(i, 1)) continue;
      const vEnd = [s[n].tips[i][0] - s[n - 1].tips[i][0], s[n].tips[i][1] - s[n - 1].tips[i][1]];
      const vStart = [s[1].tips[i][0] - s[0].tips[i][0], s[1].tips[i][1] - s[0].tips[i][1]];
      const dv = Math.hypot(vEnd[0] - vStart[0], vEnd[1] - vStart[1]);
      if (dv > size * 0.02 && dv > typicalAccel(i) * 2.5) {
        issues.push({ level: 'warn', check: 'loop-hitch', bone: name(i), detail: `speed changes ${dv.toFixed(1)}px/frame across the loop point (usual ${typicalAccel(i).toFixed(1)}): a hitch` });
        break;
      }
    }
  }

  // Pop: one frame moves far more than both neighbours (a jump), unlike an impact (fast then stop).
  const pops = new Map<number, string[]>();
  for (const i of moving) {
    for (let f = 2; f < s.length - 1; f++) {
      if (!seenStep(i, f)) continue;
      const d = step(i, f), around = Math.max(step(i, f - 1), step(i, f + 1));
      if (d > size * 0.03 && d > around * 4) (pops.get(f) ?? pops.set(f, []).get(f)!).push(name(i));
    }
  }
  for (const [f, bones] of pops) issues.push({ level: 'warn', check: 'pop', frames: [f - 1, f], bone: bones.slice(0, 4).join(', ') + (bones.length > 4 ? ` +${bones.length - 4}` : ''), detail: 'all its travel lands on one frame: reads as a pop. Strikes: spread over 2-3 frames or add a smear; else check keys/curves' });

  // Dead holds: nothing moves for a while (reads frozen). A one-shot may end still.
  let run = 0;
  const holdFrames = Math.round(fps * 0.3);
  for (let f = 1; f < s.length; f++) {
    const max = Math.max(...moving.map((i) => step(i, f)));
    run = max < stillPx ? run + 1 : 0;
    const endsRun = run > 0 && (f === s.length - 1 || Math.max(...moving.map((i) => step(i, f + 1))) >= stillPx);
    if (endsRun && run >= holdFrames && !(f === s.length - 1 && !loop)) {
      issues.push({ level: 'warn', check: 'dead-hold', frames: [f - run, f], detail: 'everything stops: add a moving hold (drift layer) so it stays alive' });
    }
  }

  issues.push(...footChecks(data, s, size));
  issues.push(...reachChecks(data, s));
  issues.push(...keyChecks(data, anim));
  return issues;
}

function footBones(data: SkeletonData): number[] {
  const roles = (data.extra.skeleton as any)?.kineto?.roles ?? {};
  const named = Object.entries(roles).filter(([k]) => /^foot/.test(k) && !/target/.test(k)).map(([, v]) => (Array.isArray(v) ? v[v.length - 1] : v) as string);
  let list = named.length ? named : data.bones.filter((b) => /foot/i.test(b.name) && !/target|ik|control/i.test(b.name)).map((b) => b.name);
  // No foot bones: the leg chain's last bone tip is the foot.
  if (!list.length) list = Object.entries(roles).filter(([k, v]) => /^leg/.test(k) && Array.isArray(v)).map(([, v]) => (v as string[])[(v as string[]).length - 1]);
  return list.map((n) => data.bones.findIndex((b) => b.name === n)).filter((i) => i >= 0);
}

function footChecks(data: SkeletonData, s: Sample[], size: number): Issue[] {
  const out: Issue[] = [];
  for (const i of footBones(data)) {
    // Track whichever end of the bone is lower: the foot.
    const tipLow = s.reduce((n, x) => n + (x.tips[i][1] < x.origins[i][1] ? 1 : -1), 0) > 0;
    const pt = (x: Sample) => (tipLow ? x.tips[i] : x.origins[i]);
    const ys = s.map((x) => pt(x)[1]);
    const ground = Math.min(...ys);
    const tol = size * 0.012;
    let runStart = -1;
    const flush = (end: number) => {
      if (runStart < 0 || end - runStart < 4) return;
      const vx: number[] = [];
      for (let f = runStart + 2; f <= end - 1; f++) vx.push(pt(s[f])[0] - pt(s[f - 1])[0]);
      const spread = Math.max(...vx) - Math.min(...vx);
      if (spread > size * 0.012) out.push({ level: 'warn', check: 'foot-slide', frames: [runStart, end], bone: data.bones[i].name, detail: `planted foot speed varies by ${spread.toFixed(1)}px/frame: it skates (keep planted feet at a constant speed, or still)` });
    };
    for (let f = 0; f < s.length; f++) {
      const vy = f > 0 ? Math.abs(ys[f] - ys[f - 1]) : 0;
      const down = ys[f] - ground < tol && vy < tol * 0.5;
      if (down && runStart < 0) runStart = f;
      if (!down && runStart >= 0) { flush(f - 1); runStart = -1; }
    }
    flush(s.length - 1);
    if (ground < -size * 0.01) out.push({ level: 'warn', check: 'below-ground', bone: data.bones[i].name, detail: `foot goes ${(-ground).toFixed(1)}px below the ground line` });
  }
  return out;
}

/** A two-bone IK chain pulled straight can't reach its target: the foot drags or the knee snaps. */
function reachChecks(data: SkeletonData, s: Sample[]): Issue[] {
  const out: Issue[] = [];
  for (const c of data.ik) {
    if (c.bones.length !== 2) continue;
    const [p, ch] = c.bones;
    const l1 = Math.hypot(data.bones[ch].x, data.bones[ch].y), l2 = data.bones[ch].length;
    if (!l1 || !l2) continue;
    let from = -1, worst = 0;
    const flush = (f: number) => {
      if (from >= 0) out.push({ level: 'warn', check: 'ik-reach', frames: [from, f], bone: data.bones[ch].name, detail: `${c.name} misses its target by up to ${worst.toFixed(1)}px: the limb is pulled straight (lower the hip, shorten the step)` });
      from = -1; worst = 0;
    };
    s.forEach((x, f) => {
      const tip = x.tips[ch], t = x.origins[c.target];
      const miss = x.ikMix[c.name] ? Math.hypot(t[0] - tip[0], t[1] - tip[1]) : 0;
      if (miss > (l1 + l2) * 0.02) { if (from < 0) from = f; worst = Math.max(worst, miss); } else flush(f - 1);
    });
    flush(s.length - 1);
  }
  return out;
}

function keyChecks(data: SkeletonData, anim: Animation): Issue[] {
  const out: Issue[] = [];
  const rot = anim.timelines.filter((t) => t.kind === 'rotate');
  if (rot.length >= 4) {
    const sig = rot.map((t) => ('times' in t ? t.times.map((x) => x.toFixed(3)).join(',') : ''));
    if (sig.every((x) => x === sig[0])) out.push({ level: 'warn', check: 'lockstep', detail: 'every bone is keyed on the same frames: add overlap (offset children 1-3 frames)' });
    let linear = 0, segs = 0;
    for (const t of rot) if (t.kind === 'rotate') { segs += t.curves.length - 1; linear += t.curves.slice(0, -1).filter((c) => c === 'linear').length; }
    if (segs > 8 && linear / segs > 0.6) out.push({ level: 'warn', check: 'linear', detail: `${Math.round((linear / segs) * 100)}% of rotation segments are linear: mechanical spacing` });
  }
  void data;
  return out;
}
