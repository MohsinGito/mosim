import { Physics } from '../../../engine/core/Physics';
import { play } from './helpers';
import type { Example, ExampleCtx } from './types';

const SAMPLES = 120, SPAN = 1400, ADJUST_SPEED = 600;
const FEET = ['foot_fl_target', 'foot_fr_target', 'foot_bl_target', 'foot_br_target'];
const line = new Float32Array(SAMPLES * 2);

function ground(ctx: ExampleCtx, x: number) {
  const slope = Number(ctx.values.slope), bump = Number(ctx.values.bumps);
  return x * slope + Math.sin(x / 70) * bump + Math.sin(x / 23 + 1) * bump * 0.35;
}

/** Feet IK targets snap to a sloped, bumpy ground line; the body settles to the lower foot. */
export const groundConstraint: Example = {
  id: 'ground',
  title: 'Ground constraint',
  group: 'More examples',
  skeleton: 'ember',
  debug: { constraints: true },
  about: 'Ember\'s four leg IKs aim at paw target bones. Each frame they are moved onto the ground height under them, '
    + 'and the skeleton drops to the lowest paw, easing at a capped speed. Slide Ember along the terrain.',
  controls: [
    { type: 'slider', id: 'x', label: 'Position', min: -600, max: 600, step: 1, value: 0 },
    { type: 'slider', id: 'slope', label: 'Slope', min: -0.6, max: 0.6, step: 0.01, value: 0.15 },
    { type: 'slider', id: 'bumps', label: 'Bumps', min: 0, max: 40, step: 0.5, value: 14 },
    { type: 'select', id: 'anim', label: 'Animation', options: ['idle', 'hit'], value: 'idle',
      change: (ctx, v) => play(ctx, 0, v, true) },
  ],
  setup(ctx) {
    play(ctx, 0, 'idle', true);
    ctx.vars.body = 0;
  },
  update(ctx, dt) {
    const sk = ctx.skeleton;
    sk.x = Number(ctx.values.x);
    const feet = FEET.map((n) => sk.findBone(n)).filter((b) => b !== null);
    const lowest = Math.min(...feet.map((b) => ground(ctx, sk.x + b.data.setupPose.x * sk.scaleX)));
    const cur = ctx.vars.body as number, step = ADJUST_SPEED * dt;
    ctx.vars.body = Number.isFinite(lowest) ? cur + Math.max(-step, Math.min(step, lowest - cur)) : 0;
    sk.y = ctx.vars.body as number;
  },
  afterApply(ctx) {
    const sk = ctx.skeleton;
    sk.updateWorldTransform(Physics.none);
    for (const n of FEET) {
      const b = sk.findBone(n);
      if (!b) continue;
      const wx = b.appliedPose.worldX;
      b.pose.y += (ground(ctx, wx) - b.appliedPose.worldY) / (sk.scaleY || 1);
    }
  },
  draw(ctx, d) {
    const x0 = ctx.skeleton.x - SPAN / 2;
    for (let i = 0; i < SAMPLES; i++) {
      const x = x0 + (i / (SAMPLES - 1)) * SPAN;
      line[i * 2] = x;
      line[i * 2 + 1] = ground(ctx, x);
    }
    d.path(line, '#57d38c', 2);
  },
};
