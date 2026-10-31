import { skeletonBounds } from '../../../engine/render/geometry';
import { play } from './helpers';
import type { Example } from './types';

const PAD = 40, HEADER = 70, BLINK_MIN_S = 1.5, BLINK_MAX_S = 4;
const box = new Float32Array(4);

/** 6: a character presented inside a UI card, with blinking layered on a second track. */
export const uiPanel: Example = {
  id: 'ui-panel',
  title: '6 · Character in a UI panel',
  group: 'Getting started',
  skeleton: 'gloop',
  about: 'The character as part of a page UI: framed in a card, idle on track 0 and a blink on track 1 at random '
    + 'intervals. In a game, render it into the panel\'s rect the same way.',
  controls: [
    { type: 'toggle', id: 'blink', label: 'Random blinks', value: true },
    { type: 'button', label: 'Blink now', run: (ctx) => play(ctx, 1, 'blink', false) },
    { type: 'toggle', id: 'card', label: 'Show the card', value: true },
  ],
  setup(ctx) {
    play(ctx, 0, 'talk', true);
    ctx.vars.next = ctx.time + BLINK_MIN_S;
  },
  update(ctx) {
    if (!ctx.values.blink || ctx.time < (ctx.vars.next as number)) return;
    play(ctx, 1, 'blink', false);
    ctx.vars.next = ctx.time + BLINK_MIN_S + Math.random() * (BLINK_MAX_S - BLINK_MIN_S);
  },
  draw(ctx, d) {
    if (!ctx.values.card) return;
    if (!ctx.vars.frame) ctx.vars.frame = Array.from(skeletonBounds(ctx.skeleton, box));
    const [x0, y0, x1, y1] = ctx.vars.frame as number[];
    const l = x0 - PAD, r = x1 + PAD, b = y0 - PAD, t = y1 + PAD + HEADER;
    d.path([l, b, r, b, r, t, l, t, l, b], '#4c9dffaa', 2);
    d.line(l, t - HEADER, r, t - HEADER, '#4c9dff66', 1);
    d.text(l + 24, t - HEADER / 2, 'CHARACTER · Gloop', '#dfe3ea');
  },
};
