import { MixFrom } from '../../../engine/core/animation/MixFrom';
import type { BlendMode } from '../../../engine/core/SlotData';
import { every, play, queue } from './helpers';
import type { Example, ExampleCtx } from './types';
import { zephyrFx } from './zephyr-fx';

const speed = (value = 1) => ({ type: 'slider' as const, id: 'speed', label: 'Speed', min: 0, max: 2, step: 0.01, value,
  change: (ctx: Parameters<Example['setup']>[0], v: number) => { ctx.state.timeScale = v; } });

const BLENDS = ['normal', 'additive', 'multiply', 'screen'];

function blend(ctx: ExampleCtx) {
  const slot = ctx.data.findSlot(String(ctx.values.slot));
  if (slot) slot.blendMode = BLENDS.indexOf(String(ctx.values.blend)) as BlendMode;
}

export const blendModes: Example = {
  id: 'blend-modes',
  title: 'Blend modes',
  group: 'More examples',
  skeleton: 'zephyr',
  debug: { bones: false },
  about: 'Each slot has a blend mode. Pick a slot and a mode: additive brightens what is under it (premultiplied '
    + 'alpha), multiply darkens, screen lightens softly. The thunder breath repeats over the idle.',
  controls: [
    speed(),
    { type: 'select', id: 'slot', label: 'Slot', value: 'whisker_f', options: (ctx) => ctx.data.slots.map((x) => x.name),
      change: (ctx) => blend(ctx) },
    { type: 'select', id: 'blend', label: 'Blend', value: 'additive', options: BLENDS, change: (ctx) => blend(ctx) },
  ],
  setup(ctx) { blend(ctx); play(ctx, 0, 'idle', true); },
  update(ctx) {
    every(ctx, 'thunder', 3, () => { play(ctx, 0, 'thunder', false); queue(ctx, 0, 'idle', true); });
  },
};

const FREEZE_POINT_S = 0.4, FROZEN_S = 2, WAIT_S = 1;
const ICE: [number, number, number] = [0.3, 0.65, 1];

/** Pounces, freezes mid-air with an icy tint, then thaws back to idle. */
export const freeze: Example = {
  id: 'freeze',
  title: 'Freeze and tint',
  group: 'More examples',
  skeleton: 'ember',
  tab: 'events',
  about: 'Every few seconds: fire bite, then at the freeze point stop the track (timeScale 0) and tint the whole '
    + 'skeleton icy blue (Skeleton.color). Hold, then thaw back to idle and clear the tint.',
  controls: [{ type: 'toggle', id: 'loop', label: 'Repeat', value: true }],
  setup(ctx) {
    play(ctx, 0, 'idle', true);
    ctx.vars.phase = 'wait';
    ctx.vars.at = ctx.time + WAIT_S;
  },
  update(ctx) {
    if (ctx.time < (ctx.vars.at as number)) return;
    const c = ctx.skeleton.color;
    switch (ctx.vars.phase) {
      case 'wait':
        if (!ctx.values.loop) return;
        play(ctx, 0, 'attack', false);
        ctx.vars.phase = 'freezing'; ctx.vars.at = ctx.time + FREEZE_POINT_S; return;
      case 'freezing': {
        const e = ctx.state.getTrack(0);
        if (e) e.timeScale = 0;
        c.set(ICE[0], ICE[1], ICE[2], 1);
        ctx.log('frozen');
        ctx.vars.phase = 'frozen'; ctx.vars.at = ctx.time + FROZEN_S; return;
      }
      default:
        c.set(1, 1, 1, 1);
        play(ctx, 0, 'idle', true);
        ctx.log('thawed');
        ctx.vars.phase = 'wait'; ctx.vars.at = ctx.time + WAIT_S;
    }
  },
};

/** The hop animation applied at a chosen time instead of played. */
export const animationAsValue: Example = {
  id: 'animation-as-value',
  title: 'Animation as a value',
  group: 'More examples',
  skeleton: 'gloop',
  debug: { bones: false },
  tab: 'events',
  about: 'No tracks: each frame the hop animation is applied directly at time = value × duration, '
    + 'so a slider (or any game value: charge, health, progress) poses the character.',
  controls: [
    { type: 'slider', id: 'value', label: 'Value', min: 0, max: 1, step: 0.001, value: 0.25 },
    { type: 'toggle', id: 'auto', label: 'Animate the value', value: false },
  ],
  setup() {},
  update(ctx) {
    if (ctx.values.auto) ctx.values.value = (Math.sin(ctx.time * 1.3) + 1) / 2;
  },
  afterApply(ctx) {
    const a = ctx.data.findAnimation('hop');
    const t = Number(ctx.values.value) * (a?.duration ?? 1);
    a?.apply(ctx.skeleton, 0, t, false, null, 1, MixFrom.setup, false, false, false);
  },
};

export const clipping: Example = {
  id: 'clipping',
  title: 'Clipping mask',
  group: 'More examples',
  skeleton: 'gloop',
  about: 'A clipping slot uses the body outline as a mask, so bubbles rising on track 1 are cut off at the jelly\'s '
    + 'edge. Turn on Clipping in the View menu to see the mask polygon.',
  controls: [speed()],
  setup(ctx) {
    play(ctx, 0, 'idle', true);
    play(ctx, 1, 'bubbles', true);
  },
};

export const pathConstraints: Example = {
  id: 'path-constraints',
  title: 'Path constraints',
  group: 'More examples',
  skeleton: 'zephyr',
  debug: { paths: true, bones: false },
  about: 'The path skin turns on a path constraint and five control bones. The control bones bend the path (a Bezier '
    + 'curve) and the body chain follows it. Select the path constraint in the tree to change its mixes live.',
  controls: [speed()],
  setup(ctx) {
    ctx.setSkins(['default', 'path']);
    play(ctx, 0, 'slither', true);
  },
};

export const flying: Example = {
  id: 'flying',
  title: 'Flying',
  group: 'More examples',
  skeleton: 'mothra',
  debug: { bones: false },
  about: 'Wings are weighted meshes over three-bone chains. They beat with a quick downstroke and a slow upstroke, and '
    + 'scale across the bone to fold toward the camera. Forward flight leans in and trails the legs.',
  controls: [speed(), { type: 'select', id: 'anim', label: 'Animation', options: ['idle', 'fly'], value: 'fly',
    change: (ctx, v) => { play(ctx, 0, v, true, 0.3); } }],
  setup(ctx) { play(ctx, 0, 'fly', true); },
};

const THUNDER_REPEAT_S = 3.5;

function thunder(ctx: ExampleCtx) {
  play(ctx, 0, 'thunder', false);
  queue(ctx, 0, 'idle', true);
}

export const effectEvents: Example = {
  id: 'effect-events',
  title: 'Effects and events',
  group: 'More examples',
  skeleton: 'zephyr',
  tab: 'events',
  about: 'The skeleton holds motion only. Thunder fires "gather" as it rears and "thunder" on the breath frame; the '
    + 'listener logs them and the game draws its own effects there (charge arcs, the bolt, a hitstop). A game would '
    + 'also play a sound or deal damage.',
  controls: [{ type: 'toggle', id: 'repeat', label: 'Repeat', value: true },
    { type: 'button', label: 'Thunder', run: (ctx) => thunder(ctx) }],
  setup(ctx) {
    zephyrFx.setup?.(ctx);
    ctx.state.addListener({ event: (_e, ev) => {
      if (ev.data.name === 'gather') ctx.log('gather: charge up');
      if (ev.data.name === 'thunder') ctx.log('thunder: deal damage');
    } });
    thunder(ctx);
  },
  update(ctx, dt) {
    if (ctx.values.repeat) every(ctx, 'thunder', THUNDER_REPEAT_S, () => thunder(ctx));
    zephyrFx.update?.(ctx, dt);
  },
  afterApply: zephyrFx.afterApply,
  draw: zephyrFx.draw,
};
