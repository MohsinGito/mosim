import { play } from './helpers';
import type { Example } from './types';

/** Any animation on any track: the Tracks tab is the tester. */
export const animationTester: Example = {
  id: 'animation-tester',
  title: 'Animation tester',
  group: 'More examples',
  skeleton: 'ronin',
  about: 'Pick animations per track in the Tracks tab below: loop, mix duration, alpha, additive, reverse, speed, '
    + 'delay, Set or Queue. Try run on track 0 and hit on track 1 at half alpha. Open any file from the top bar to test it.',
  setup(ctx) {
    ctx.state.data.defaultMix = 0.2;
    play(ctx, 0, 'idle', true);
  },
};

/** Two locomotion tracks blended by alpha, plus a procedural sway on top. */
export const stagger: Example = {
  id: 'stagger',
  title: 'Stagger (track mixing)',
  group: 'More examples',
  skeleton: 'ronin',
  about: 'Idle on track 0, run on track 1 at partial alpha so the two blend into a shuffling stagger, and a sway added '
    + 'to the hip and torso after the animations apply.',
  controls: [
    { type: 'slider', id: 'alpha', label: 'Run alpha', min: 0, max: 1, step: 0.01, value: 0.35,
      change: (ctx, v) => { const e = ctx.state.getTrack(1); if (e) e.alpha = v; } },
    { type: 'slider', id: 'sway', label: 'Sway (°)', min: 0, max: 25, step: 0.5, value: 10 },
    { type: 'slider', id: 'speed', label: 'Speed', min: 0.2, max: 1.5, step: 0.01, value: 0.8,
      change: (ctx, v) => { ctx.state.timeScale = v; } },
  ],
  setup(ctx) {
    play(ctx, 0, 'idle', true);
    const e = play(ctx, 1, 'run', true);
    if (e) e.alpha = 0.35;
    ctx.state.timeScale = 0.8;
  },
  afterApply(ctx) {
    const sway = Number(ctx.values.sway), t = ctx.time;
    const hip = ctx.skeleton.findBone('hip'), torso = ctx.skeleton.findBone('torso');
    if (hip) hip.pose.rotation += Math.sin(t * 1.7) * sway * 0.4;
    if (torso) torso.pose.rotation += Math.sin(t * 2.3 + 1) * sway;
  },
};

const STEPS = 60;

/** The skeleton advances in fixed steps, like a game updating at a fixed rate, while rendering every frame. */
export const fixedTimestep: Example = {
  id: 'fixed-timestep',
  title: 'Fixed timestep updates',
  group: 'More examples',
  skeleton: 'ronin',
  about: 'With fixed steps on, AnimationState only advances in whole steps of 1/rate seconds, accumulating the '
    + 'frame time in between. Lower the rate to see the stepping; turn it off for per-frame updates.',
  controls: [
    { type: 'toggle', id: 'fixed', label: 'Fixed steps', value: true },
    { type: 'slider', id: 'rate', label: 'Steps / s', min: 4, max: STEPS, step: 1, value: 12 },
  ],
  setup(ctx) {
    play(ctx, 0, 'run', true);
  },
  update(ctx) {
    ctx.setFixedStep(ctx.values.fixed ? 1 / Number(ctx.values.rate) : 0);
  },
};
