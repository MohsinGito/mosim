import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, test } from 'vitest';
import { AnimationState, AnimationStateData, docToRuntime, Physics, readSkeleton, Skeleton, TextureAtlas } from '../../engine';
import type { Animation } from '../../engine/doc/data';
import { buildMotion, compileMotion } from '../../tools/motion/compile';
import { loadLibrary } from '../../tools/motion/library';
import type { MotionSpec } from '../../tools/motion/spec';

const dir = join(__dirname, '../../examples/ronin');
const json = JSON.parse(readFileSync(join(dir, 'out/ronin.json'), 'utf8'));
const atlas = new TextureAtlas(readFileSync(join(dir, 'out/ronin.atlas'), 'utf8'));
const library = loadLibrary(dir);
const specs = readdirSync(join(dir, 'motions')).map((f) => ({ name: basename(f, '.json'), ...JSON.parse(readFileSync(join(dir, 'motions', f), 'utf8')) }) as MotionSpec);

/** Bone world transforms and slot attachments every 1/60 s, physics included. */
function sample(anim: Animation): number[][] {
  const doc = readSkeleton(json);
  doc.animations = [anim];
  const data = docToRuntime(doc, atlas);
  const sk = new Skeleton(data);
  sk.setupPose();
  const st = new AnimationState(new AnimationStateData(data));
  st.setAnimation(0, anim.name, false);
  const out: number[][] = [];
  for (let i = 0; i <= Math.ceil(anim.duration * 60) + 2; i++) {
    st.update(1 / 60);
    st.apply(sk);
    sk.update(1 / 60);
    sk.updateWorldTransform(Physics.update);
    out.push(sk.bones.flatMap(({ appliedPose: b }) => [b.worldX, b.worldY, b.a, b.b, b.c, b.d]));
    out.push(sk.slots.map((s) => s.appliedPose.attachment?.name.length ?? -1));
  }
  return out;
}

test.each(specs.map((s) => [s.name, s]))('%s: dropping redundant keys keeps every sampled pose', (_name, spec) => {
  const full = buildMotion(readSkeleton(json), spec, library), reduced = compileMotion(readSkeleton(json), spec, library);
  const a = sample(full), b = sample(reduced);
  expect(b.length).toBe(a.length);
  let worst = 0;
  for (let f = 0; f < a.length; f++) for (let i = 0; i < a[f].length; i++) worst = Math.max(worst, Math.abs(a[f][i] - b[f][i]));
  expect(worst).toBeLessThan(1e-3);
});
