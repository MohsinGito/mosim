import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  AnimationState, AnimationStateData, AtlasAttachmentLoader, Physics, Skeleton, SkeletonJson, slotVertices,
  TextureAtlas,
} from '../engine';
import { as43, scaleSkeletonJson } from '../tools/lib/scale-json';

const K = 0.37;
const root = join(__dirname, '..');

/** Bone world transforms and attachment vertices over every animation, stepped at 1/60 with physics. */
function poses(json: object, atlas: TextureAtlas, scale: number): number[] {
  const reader = new SkeletonJson(new AtlasAttachmentLoader(atlas));
  reader.scale = scale;
  const data = reader.readSkeletonData(json);
  const out: number[] = [];
  for (const anim of data.animations) {
    const sk = new Skeleton(data);
    if (!data.defaultSkin?.attachments.some((m) => m && Object.keys(m).length) && data.skins[0]) sk.setSkin(data.skins[0]);
    sk.setupPose();
    const st = new AnimationState(new AnimationStateData(data));
    st.setAnimation(0, anim.name, true);
    const steps = Math.min(240, Math.ceil(anim.duration * 60) + 1);
    for (let i = 0; i < steps; i++) {
      st.update(1 / 60);
      st.apply(sk);
      sk.update(1 / 60);
      sk.updateWorldTransform(Physics.update);
      if (i % 7) continue;
      for (const { appliedPose: b } of sk.bones) out.push(b.worldX, b.worldY, b.a, b.b, b.c, b.d);
      for (const slot of sk.slots) out.push(...(slotVertices(sk, slot) ?? []));
    }
  }
  return out;
}

const cases: string[][] = [];
const examples = join(root, 'examples');
if (existsSync(examples)) {
  for (const d of readdirSync(examples)) {
    const j = join(examples, d, 'out', `${d}.json`), a = join(examples, d, 'out', `${d}.atlas`);
    if (existsSync(j) && existsSync(a)) cases.push([d, j, a]);
  }
}

test.each(cases)('%s: scaled JSON at 1 = original JSON loaded at scale K', (_name, jsonPath, atlasPath) => {
  const atlas = new TextureAtlas(readFileSync(atlasPath, 'utf8'));
  const raw = JSON.parse(readFileSync(jsonPath, 'utf8'));
  const json = as43(raw);
  const want = poses(json, atlas, K), got = poses(scaleSkeletonJson(json, K), atlas, 1);
  expect(got.length).toBe(want.length);
  let worst = 0;
  for (let i = 0; i < want.length; i++) worst = Math.max(worst, Math.abs(got[i] - want[i]) / Math.max(1, Math.abs(want[i])));
  expect(worst).toBeLessThan(1e-4);
});
