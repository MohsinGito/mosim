import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  AnimationState, AnimationStateData, docToRuntime, loadSkeletonData, MixFrom, Physics, readSkeleton, Skeleton, TextureAtlas,
  writeSkeleton,
} from '../engine';

const dir = join(__dirname, '../examples/ronin/out');
const json = JSON.parse(readFileSync(join(dir, 'ronin.json'), 'utf8'));
const atlas = new TextureAtlas(readFileSync(join(dir, 'ronin.atlas'), 'utf8'));

function play(anim: string, steps: number) {
  const data = loadSkeletonData(json, atlas);
  const sk = new Skeleton(data);
  const st = new AnimationState(new AnimationStateData(data));
  st.setAnimation(0, anim, true);
  for (let i = 0; i < steps; i++) {
    st.update(1 / 60);
    st.apply(sk);
    sk.update(1 / 60);
    sk.updateWorldTransform(Physics.update);
  }
  return sk.bones.map(({ appliedPose: b }) => [b.worldX, b.worldY, b.a, b.c]);
}

test('same inputs give the same pose, physics included', () => {
  expect(play('run', 97)).toEqual(play('run', 97));
});

test('write then read keeps a written file', () => {
  const written = writeSkeleton(readSkeleton(json));
  expect(writeSkeleton(readSkeleton(written))).toEqual(written);
});

test('wx/wy move a bone that way on screen, whatever its parent points at', async () => {
  const { compileMotion } = await import('../tools/motion/compile');
  const doc = readSkeleton(json);
  doc.animations.push(compileMotion(doc, { name: 'nudge', frames: 1, keys: [{ frame: 0, pose: 'p' }], poses: { p: { head: { wx: 10, wy: -20 } } } }));
  const data = docToRuntime(doc, atlas);
  const head = (move: boolean) => {
    const sk = new Skeleton(data);
    sk.setupPose();
    if (move) data.findAnimation('nudge')!.apply(sk, 0, 0, false, null, 1, MixFrom.setup, false, false, false);
    sk.updateWorldTransform(Physics.reset);
    const b = sk.findBone('head')!.appliedPose;
    return [b.worldX, b.worldY];
  };
  const [x0, y0] = head(false), [x1, y1] = head(true);
  expect(x1 - x0).toBeCloseTo(10, 3);
  expect(y1 - y0).toBeCloseTo(-20, 3);
});
