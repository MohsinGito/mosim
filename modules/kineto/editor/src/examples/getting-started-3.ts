import { play } from './helpers';
import type { Example, ExampleCtx } from './types';

const MIN_WAIT_S = 0.6, MAX_WAIT_S = 2.5, HIT_OUT_S = 0.2;

/** 3: a second track layered over the run. */
export const controllingContinued: Example = {
  id: 'controlling-continued',
  title: '3 · Layering tracks',
  group: 'Getting started',
  skeleton: 'ronin',
  about: 'Ronin runs on track 0 while hits land on track 1 at random times. Track 1 plays at partial alpha, so the '
    + 'flinch mixes over the run instead of stopping it. Alpha 1 lets the hit take over completely.',
  controls: [
    { type: 'toggle', id: 'auto', label: 'Random hits', value: true },
    { type: 'button', label: 'Hit', run: (ctx) => hit(ctx) },
    { type: 'slider', id: 'alpha', label: 'Hit alpha', min: 0, max: 1, step: 0.01, value: 0.6 },
  ],
  setup(ctx) {
    ctx.state.data.defaultMix = 0.2;
    play(ctx, 0, 'run', true);
    ctx.vars.next = ctx.time + 1;
  },
  update(ctx) {
    if (!ctx.values.auto || ctx.time < (ctx.vars.next as number)) return;
    hit(ctx);
    ctx.vars.next = ctx.time + MIN_WAIT_S + Math.random() * (MAX_WAIT_S - MIN_WAIT_S);
  },
};

function hit(ctx: ExampleCtx) {
  const e = play(ctx, 1, 'hit', false, 0.05);
  if (!e) return;
  e.alpha = Number(ctx.values.alpha);
  ctx.state.addEmptyAnimation(1, HIT_OUT_S, 0);
}
