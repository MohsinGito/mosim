import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  AnimationState, AnimationStateData, AtlasAttachmentLoader, Physics, readSkeleton, Skeleton, SkeletonBinary, SkeletonJson,
  TextureAtlas, writeSkeleton, writeSkeletonBinary, type SkeletonData,
} from '../engine';

const STEP = 1 / 60;
const examples = join(__dirname, '../examples');
const cases: [string, string][] = [];
if (existsSync(examples)) {
  for (const d of readdirSync(examples)) {
    const json = join(examples, d, 'out', `${d}.json`);
    if (existsSync(json)) cases.push([d, json]);
  }
}

/** Bone world transforms and slot attachments of every animation, stepped at 60 fps with physics. */
function sample(data: SkeletonData): number[] {
  const out: number[] = [];
  for (const anim of data.animations) {
    const sk = new Skeleton(data);
    const st = new AnimationState(new AnimationStateData(data));
    sk.setupPose();
    st.setAnimation(0, anim.name, true);
    const frames = Math.max(2, Math.ceil(anim.duration / STEP) + 1);
    for (let f = 0; f < frames; f++) {
      st.update(STEP);
      st.apply(sk);
      sk.update(STEP);
      sk.updateWorldTransform(Physics.update);
      for (const { appliedPose: b } of sk.bones) out.push(b.worldX, b.worldY, b.a, b.b, b.c, b.d);
      for (const s of sk.slots) out.push(s.appliedPose.attachment ? 1 : 0);
    }
  }
  return out;
}

/** .skel stores 32-bit floats, so compare against the JSON rounded the same way. */
const float32 = (o: unknown): unknown => typeof o === 'number' ? Math.fround(o) : Array.isArray(o) ? o.map(float32)
  : o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, float32(v)])) : o;

test.each(cases)('%s: .skel reads back as the same skeleton as the JSON', (_name, path) => {
  const atlas = new TextureAtlas(readFileSync(path.replace(/\.json$/, '.atlas'), 'utf8'));
  const json = writeSkeleton(readSkeleton(JSON.parse(readFileSync(path, 'utf8'))));
  const fromJson = new SkeletonJson(new AtlasAttachmentLoader(atlas)).readSkeletonData(float32(json));
  const bytes = writeSkeletonBinary(readSkeleton(json));
  const fromBinary = new SkeletonBinary(new AtlasAttachmentLoader(atlas)).readSkeletonData(bytes);
  expect(fromBinary.animations.map((a) => a.name)).toEqual(fromJson.animations.map((a) => a.name));
  const a = sample(fromJson), b = sample(fromBinary);
  expect(b.length).toBe(a.length);
  let max = 0;
  for (let i = 0; i < a.length; i++) max = Math.max(max, Math.abs(a[i] - b[i]) / Math.max(1, Math.abs(a[i])));
  expect(max).toBeLessThan(1e-5);
});
