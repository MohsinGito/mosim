import { expect, test } from 'vitest';
import {
  AnimationState, AnimationStateData, loadSkeletonData, Physics, Skeleton, TextureAtlas, writeAtlas, writeSkeleton, writeSkeletonBinary,
} from '../engine';
import { buildRig } from '../tools/lib/build-rig';
import { blank, type RGBA } from '../tools/lib/image';
import { pack } from '../tools/lib/pack';
import type { Part } from '../tools/lib/parts';
import { validate, type RigSpec } from '../tools/lib/rigspec';
import { compileMotion } from '../tools/motion/compile';

const SIZE = 128;

function rect(x: number, y: number, w: number, h: number): RGBA {
  const img = blank(SIZE, SIZE);
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) img.data.set([200, 100, 50, 255], (yy * SIZE + xx) * 4);
  return img;
}

const parts: Part[] = Object.entries({
  body: rect(54, 60, 20, 40), 'body--gold': rect(54, 60, 20, 40), arm_f: rect(74, 62, 20, 6), arm_b: rect(34, 62, 20, 6),
  rope: rect(74, 100, 40, 4), mask: rect(10, 10, 20, 20), bg: rect(5, 5, 30, 30), 'fx--1': rect(100, 10, 8, 8), 'fx--2': rect(98, 8, 12, 12),
}).map(([name, img]) => ({ name, file: '', img }));

const spec: RigSpec = {
  name: 't4', origin: [64, 110],
  bones: [
    { name: 'body', at: [64, 100], to: [64, 60] },
    { name: 'arm_f', parent: 'body', at: [74, 65], to: [94, 65] },
    { name: 'arm_b', parent: 'body', at: [54, 65], to: [34, 65] },
    { name: 'ctrl', at: [100, 102] },
    { name: 'rope_1', at: [74, 102], to: [94, 102] },
    { name: 'rope_2', parent: 'rope_1', at: [94, 102], to: [114, 102] },
    { name: 'fx', at: [104, 14] },
  ],
  slots: [
    { part: 'arm_b', bone: 'arm_b' }, { part: 'rope', bone: 'rope_1', mesh: { bones: ['rope_1', 'rope_2'], pin: false } },
    { part: 'body', bone: 'body' }, { part: 'arm_f', bone: 'arm_f' },
    { part: 'mask', bone: 'root', clip: { end: 'bg' } }, { part: 'bg', bone: 'root' }, { part: 'fx', bone: 'fx', sequence: { setup: 1 } },
  ],
  transform: [{ name: 'mirror', source: 'arm_f', bones: ['arm_b'], local: true, map: { rotate: { rotate: { scale: -1 } } } }],
  paths: [{ name: 'rope_path', points: [[74, 102], [94, 90], [114, 102]], weights: ['ctrl'], bones: ['rope_1', 'rope_2'] }],
  skins: { gold: {} },
};

function load(binary: boolean) {
  const { data, images } = buildRig(spec, parts);
  data.animations.push(compileMotion(data, {
    name: 'go', frames: 10, keys: [{ frame: 0, pose: 'p' }], poses: { p: { arm_f: { rotate: 30 }, ctrl: { y: 10 } } },
    layers: [
      { type: 'sequence', slot: 'fx', keys: [{ frame: 0, mode: 'loop', delay: 2 }] },
      { type: 'path', name: 'rope_path', keys: [{ frame: 0, position: 0.1 }] },
      { type: 'transform', name: 'mirror', keys: [{ frame: 0, mix: 1 }] },
    ],
  }));
  const packed = pack([...images].map(([name, img]) => ({ name, img })), 't4');
  return loadSkeletonData(binary ? writeSkeletonBinary(data) : writeSkeleton(data), new TextureAtlas(writeAtlas(packed.atlas)));
}

test.each([['json', false], ['skel', true]] as const)('tier 4 rig features validate and load (%s)', (_kind, binary) => {
  expect(validate(spec, new Set(parts.map((p) => p.name)))).toEqual([]);
  const data = load(binary);
  const sk = new Skeleton(data);
  sk.setupPose();
  sk.updateWorldTransform(Physics.reset);
  const slot = (n: string) => sk.findSlot(n)!.appliedPose;
  expect(slot('mask').attachment?.constructor.name).toBe('ClippingAttachment');
  expect(slot('rope_path').attachment?.constructor.name).toBe('PathAttachment');
  expect(slot('fx').sequenceIndex).toBe(-1);
  expect(data.findSkin('gold')!.getAttachment(data.findSlot('body')!.index, 'body')!.name).toBe('body--gold');

  const st = new AnimationState(new AnimationStateData(data));
  st.setAnimation(0, 'go', true);
  for (let i = 0; i < 10; i++) {
    st.update(1 / 30);
    st.apply(sk);
    sk.updateWorldTransform(Physics.update);
  }
  const rot = (n: string) => sk.findBone(n)!.appliedPose.getWorldRotationX();
  expect(rot('arm_b') - 180).toBeCloseTo(-rot('arm_f'), 3);
  expect(slot('fx').sequenceIndex).toBeGreaterThanOrEqual(0);
  expect(Math.abs(rot('rope_1'))).toBeGreaterThan(1);
});
