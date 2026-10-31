import type { Constraint } from '../../../../engine/core/Constraint';
import { IkConstraint } from '../../../../engine/core/IkConstraint';
import { PathConstraint } from '../../../../engine/core/PathConstraint';
import { PhysicsConstraint } from '../../../../engine/core/PhysicsConstraint';
import { Slider } from '../../../../engine/core/Slider';
import { TransformConstraint } from '../../../../engine/core/TransformConstraint';
import type { IkData, PhysicsData, RawConstraint, TransformData } from '../../../../engine/doc/data';
import { button, el } from '../../core/dom';
import { docConstraint } from '../../model/edits';
import { type Fields, group, head } from './common';

type AnyConstraint = Constraint<any, any, any>;

/** Live constraint parameters. They edit the setup values, which every frame starts from. */
export function constraintInspector(f: Fields, c: AnyConstraint): HTMLElement {
  const d = docConstraint(f.app.doc, c.data.name);
  if (c instanceof IkConstraint) return el('div', {}, head('IK constraint', c.data.name), ik(f, c, d as IkData | null));
  if (c instanceof TransformConstraint) {
    return el('div', {}, head('Transform constraint', c.data.name), transform(f, c, d as TransformData | null));
  }
  if (c instanceof PathConstraint) return el('div', {}, head('Path constraint', c.data.name), path(f, c, d as RawConstraint | null));
  if (c instanceof PhysicsConstraint) {
    return el('div', {}, head('Physics constraint', c.data.name), physics(f, c, d as PhysicsData | null));
  }
  if (c instanceof Slider) return el('div', {}, head('Slider', c.data.name), slider(f, c, d as RawConstraint | null));
  return head('Constraint', c.data.name);
}

function ik(f: Fields, c: IkConstraint, d: IkData | null) {
  const s = c.data.setupPose;
  return group('Mix',
    f.info('Bones', c.data.bones.map((b) => b.name).join(', ')),
    f.info('Target', c.data.target.name),
    f.slide('Mix', s.mix, 0, 1, (v) => { s.mix = v; if (d) d.mix = v; }),
    f.slide('Softness', s.softness, 0, 100, (v) => { s.softness = v; if (d) d.softness = v; }, { step: 0.5 }),
    f.choice('Bend', ['positive', 'negative'], s.bendDirection >= 0 ? 'positive' : 'negative', (v) => {
      s.bendDirection = v === 'positive' ? 1 : -1;
      if (d) d.bendPositive = v === 'positive';
    }, false),
    f.toggle('Compress', s.compress, (v) => { s.compress = v; if (d) d.compress = v; }),
    f.toggle('Stretch', s.stretch, (v) => { s.stretch = v; if (d) d.stretch = v; }),
  );
}

const MIXES = ['mixRotate', 'mixX', 'mixY', 'mixScaleX', 'mixScaleY', 'mixShearY'] as const;
const MIX_LABELS = ['Rotate', 'X', 'Y', 'Scale X', 'Scale Y', 'Shear Y'];

function transform(f: Fields, c: TransformConstraint, d: TransformData | null) {
  const s = c.data.setupPose;
  return group('Mix',
    f.info('Source', c.data.source.name),
    f.info('Bones', c.data.bones.map((b) => b.name).join(', ')),
    ...MIXES.map((k, i) => f.slide(MIX_LABELS[i], s[k], 0, 1, (v) => { s[k] = v; if (d) d[k] = v; })),
  );
}

function raw(d: RawConstraint | null, key: string, v: number) {
  if (d) d.raw[key] = v;
}

function path(f: Fields, c: PathConstraint, d: RawConstraint | null) {
  const s = c.data.setupPose;
  return group('Path',
    f.info('Slot', c.data.slot.name),
    f.info('Bones', c.data.bones.map((b) => b.name).join(', ')),
    f.num('Position', s.position, (v) => { s.position = v; raw(d, 'position', v); }, { step: 0.5 }),
    f.num('Spacing', s.spacing, (v) => { s.spacing = v; raw(d, 'spacing', v); }, { step: 0.5 }),
    f.slide('Mix rotate', s.mixRotate, 0, 1, (v) => { s.mixRotate = v; raw(d, 'mixRotate', v); }),
    f.slide('Mix X', s.mixX, 0, 1, (v) => { s.mixX = v; raw(d, 'mixX', v); }),
    f.slide('Mix Y', s.mixY, 0, 1, (v) => { s.mixY = v; raw(d, 'mixY', v); }),
  );
}

function physics(f: Fields, c: PhysicsConstraint, d: PhysicsData | null) {
  const s = c.data.setupPose, sk = f.app.skeleton;
  return el('div', {},
    group('Physics',
      f.info('Bone', c.data.bone.name),
      f.slide('Inertia', s.inertia, 0, 1, (v) => { s.inertia = v; if (d) d.inertia = v; }),
      f.slide('Strength', s.strength, 0, 300, (v) => { s.strength = v; if (d) d.strength = v; }, { step: 1 }),
      f.slide('Damping', s.damping, 0, 1, (v) => { s.damping = v; if (d) d.damping = v; }),
      f.slide('Mass', 1 / (s.massInverse || 1), 0.1, 10, (v) => { s.massInverse = 1 / v; if (d) d.mass = v; }),
      f.slide('Wind', s.wind, -50, 50, (v) => { s.wind = v; if (d) d.wind = v; }, { step: 0.5 }),
      f.slide('Gravity', s.gravity, -50, 50, (v) => { s.gravity = v; if (d) d.gravity = v; }, { step: 0.5 }),
      f.slide('Mix', s.mix, 0, 1, (v) => { s.mix = v; if (d) d.mix = v; }),
    ),
    el('div', { class: 'insp-actions' }, button('Reset physics', () => c.reset(sk))),
  );
}

function slider(f: Fields, c: Slider, d: RawConstraint | null) {
  const s = c.data.setupPose;
  return group('Slider',
    f.info('Animation', c.data.animation?.name ?? '—'),
    f.slide('Time', s.time, 0, Math.max(c.data.animation?.duration ?? 1, 0.01), (v) => { s.time = v; raw(d, 'time', v); }),
    f.slide('Mix', s.mix, 0, 1, (v) => { s.mix = v; raw(d, 'mix', v); }),
  );
}
