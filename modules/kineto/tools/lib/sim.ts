import { AnimationState } from '../../engine/core/animation/AnimationState';
import { AnimationStateData } from '../../engine/core/animation/AnimationStateData';
import { IkConstraint } from '../../engine/core/IkConstraint';
import { Physics } from '../../engine/core/Physics';
import { Skeleton } from '../../engine/core/Skeleton';
import type { SkeletonData } from '../../engine/core/SkeletonData';
import type { Skin } from '../../engine/core/Skin';
import { SkeletonRendererCore } from '../../engine/core/SkeletonRendererCore';
import type { BlendMode } from '../../engine/core/SlotData';
import { skeletonBounds } from '../../engine/render/geometry';

/** One batch to draw, copied out of SkeletonRendererCore (straight alpha). `texture` is the page's texture. */
export interface DrawItem {
  texture: unknown;
  blend: BlendMode;
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
  /** packed ARGB, straight */
  color: number;
  /** packed RGB of the two-colour tint's dark colour, 0 for none */
  dark: number;
}

export interface Sample {
  frame: number;
  time: number;
  list: DrawItem[];
  /** world [x, y] of each bone origin and tip */
  origins: [number, number][];
  tips: [number, number][];
  /** per bone: a slot on it shows an attachment with alpha > 0 */
  seen: boolean[];
  /** applied mix of each IK constraint, by name */
  ikMix: Record<string, number>;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
}

/** `skin`: by name; default is the default skin, or the first skin when the default shows nothing. */
export interface SampleOptions { skin?: string; loop?: boolean; mixFrom?: string; mixTime?: number; frames?: number; draw?: boolean }

const STEP = 1 / 120;

/**
 * Samples an animation every frame with physics simulated in small fixed steps.
 * Loops are pre-rolled one cycle so physics is already settled at frame 0.
 */
export function sampleAnimation(data: SkeletonData, anim: string | null, fps: number, opts: SampleOptions = {}): Sample[] {
  const sk = new Skeleton(data);
  const state = new AnimationState(new AnimationStateData(data));
  const core = new SkeletonRendererCore();
  const duration = anim ? data.findAnimation(anim)!.duration : 0;
  const loop = opts.loop ?? true;
  const frames = opts.frames ?? Math.max(1, Math.round(duration * fps));
  const skin = opts.skin ?? (hasAttachments(data.defaultSkin) ? null : data.skins.find(hasAttachments)?.name);
  if (skin) sk.setSkin(skin);
  sk.setupPose();
  sk.updateWorldTransform(Physics.reset);
  let clock = 0;
  const advance = (to: number) => {
    while (clock < to - 1e-9) {
      const dt = Math.min(STEP, to - clock);
      state.update(dt);
      state.apply(sk);
      sk.update(dt);
      sk.updateWorldTransform(Physics.update);
      clock += dt;
    }
  };
  if (opts.mixFrom) {
    state.setAnimation(0, opts.mixFrom, true);
    advance(0.5);
    clock = 0;
    if (anim) state.setAnimation(0, anim, loop).setMixDuration(opts.mixTime ?? 0.25);
  } else if (anim) {
    const entry = state.setAnimation(0, anim, loop);
    if (loop && duration > 0) { advance(duration); clock = 0; entry.trackTime = 0; }
  }
  state.apply(sk);
  sk.updateWorldTransform(anim ? Physics.update : Physics.reset);
  const out: Sample[] = [];
  const box = new Float32Array(4);
  for (let f = 0; f <= frames; f++) {
    // Summed physics steps land a hair before f/fps; nudge past it so stepped keys and swaps show on their frame.
    advance(f / fps + 1e-6);
    skeletonBounds(sk, box);
    out.push({
      frame: f, time: f / fps,
      list: opts.draw === false ? [] : drawList(core, sk),
      origins: sk.bones.map((b) => [b.appliedPose.worldX, b.appliedPose.worldY]),
      tips: sk.bones.map(({ appliedPose: p, data: d }) => [p.worldX + p.a * d.length, p.worldY + p.c * d.length]),
      seen: seenBones(sk),
      ikMix: Object.fromEntries(sk.constraints.filter((c) => c instanceof IkConstraint).map((c) => [c.data.name, c.appliedPose.mix])),
      bounds: { minX: box[0], minY: box[1], maxX: box[2], maxY: box[3] },
    });
  }
  return out;
}

function seenBones(sk: Skeleton): boolean[] {
  const seen = sk.bones.map(() => false);
  for (const slot of sk.slots) {
    const p = slot.appliedPose;
    if (p.attachment && p.color.a * sk.color.a > 0) seen[slot.bone.data.index] = true;
  }
  return seen;
}

function hasAttachments(skin: Skin | null | undefined): boolean {
  return !!skin && skin.attachments.some((m) => m && Object.keys(m).length > 0);
}

function drawList(core: SkeletonRendererCore, sk: Skeleton): DrawItem[] {
  const list: DrawItem[] = [];
  for (let c = core.render(sk, false); c; c = c.next) {
    list.push({
      texture: c.texture, blend: c.blendMode, positions: c.positions.slice(), uvs: c.uvs.slice(), indices: c.indices.slice(),
      color: c.colors[0], dark: c.darkColors[0],
    });
  }
  return list;
}

/** One frame box (world) that fits every sample, padded. */
export function fitBounds(samples: Sample[], pad = 0.08) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const s of samples) {
    b.minX = Math.min(b.minX, s.bounds.minX); b.minY = Math.min(b.minY, s.bounds.minY);
    b.maxX = Math.max(b.maxX, s.bounds.maxX); b.maxY = Math.max(b.maxY, s.bounds.maxY);
  }
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  return { x: b.minX - w * pad, y: b.minY - h * pad, width: w * (1 + 2 * pad), height: h * (1 + 2 * pad) };
}
