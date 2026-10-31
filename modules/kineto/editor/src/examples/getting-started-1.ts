import { every, play, queue } from './helpers';
import type { Example, ExampleCtx } from './types';

/** 1: a skeleton playing one looping animation. */
export const skeletonOnScreen: Example = {
  id: 'skeleton-on-screen',
  title: '1 · A skeleton on screen',
  group: 'Getting started',
  skeleton: 'ronin',
  about: 'Load a skeleton and loop one animation on track 0. Everything else in the editor still works: '
    + 'select bones, turn on overlays in View, scrub in the Tracks tab.',
  controls: [
    { type: 'select', id: 'anim', label: 'Animation', value: 'idle', options: (ctx) => ctx.data.animations.map((a) => a.name),
      change: (ctx, v) => play(ctx, 0, v, true) },
    { type: 'toggle', id: 'flip', label: 'Face left (scaleX = -1)', value: false,
      change: (ctx, v) => { ctx.skeleton.scaleX = v ? -1 : 1; } },
  ],
  setup(ctx) { play(ctx, 0, 'idle', true); },
};

const STEP_S = 2.8;

/** 2: setAnimation / addAnimation, flipping, and footstep events. */
export const controllingAnimation: Example = {
  id: 'controlling-animation',
  title: '2 · Controlling animation',
  group: 'Getting started',
  skeleton: 'ronin',
  tab: 'events',
  about: 'Run, stop with a combo queued into idle, then turn around. setAnimation replaces what plays; '
    + 'addAnimation queues after it. Step events show in the Events tab.',
  controls: [
    { type: 'toggle', id: 'auto', label: 'Run the demo routine', value: true },
    { type: 'button', label: 'Run', run: (ctx) => play(ctx, 0, 'run', true) },
    { type: 'button', label: 'Stop', run: (ctx) => stop(ctx) },
    { type: 'button', label: 'Turn', run: (ctx) => turn(ctx) },
    { type: 'slider', id: 'mix', label: 'Default mix', min: 0, max: 0.6, step: 0.01, value: 0.2,
      change: (ctx, v) => { ctx.state.data.defaultMix = v; } },
  ],
  setup(ctx) {
    ctx.state.data.defaultMix = 0.2;
    ctx.state.addListener({ event: (_e, ev) => { if (ev.data.name === 'step') ctx.log('footstep sound'); } });
    ctx.vars.step = 0;
    play(ctx, 0, 'run', true);
  },
  update(ctx) {
    if (!ctx.values.auto) return;
    every(ctx, 'routine', STEP_S, () => {
      const step = ((ctx.vars.step as number) + 1) % 3;
      ctx.vars.step = step;
      if (step === 0) play(ctx, 0, 'run', true);
      else if (step === 1) stop(ctx);
      else turn(ctx);
    });
  },
};

function stop(ctx: ExampleCtx) {
  play(ctx, 0, 'combo', false);
  queue(ctx, 0, 'idle', true);
}

function turn(ctx: ExampleCtx) {
  ctx.skeleton.scaleX = -ctx.skeleton.scaleX;
  play(ctx, 0, 'idle', true);
}
