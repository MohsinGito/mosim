import { play } from './helpers';
import type { Example, ExampleCtx } from './types';

interface Drag { x: number; y: number; on: boolean; base: { wind: number; gravity: number }[] }

/** Drag the skeleton with the pointer; physics constraints react to the movement. */
function physicsExample(id: string, title: string, skeleton: string, anims: [number, string][], about: string): Example {
  return {
    id, title, group: 'More examples', skeleton, pointer: true, debug: { bones: false },
    about: `${about} Drag anywhere in the viewport to move the skeleton.`,
    controls: [
      { type: 'slider', id: 'inherit', label: 'Inherit move', min: 0, max: 2, step: 0.01, value: 1 },
      { type: 'slider', id: 'wind', label: 'Wind', min: -40, max: 40, step: 0.5, value: 0, change: (ctx) => world(ctx) },
      { type: 'slider', id: 'gravity', label: 'Gravity', min: -40, max: 40, step: 0.5, value: 0, change: (ctx) => world(ctx) },
      { type: 'button', label: 'Reset physics', run: (ctx) => { for (const p of ctx.skeleton.physics) p.reset(ctx.skeleton); } },
      { type: 'button', label: 'Recenter', run: (ctx) => { ctx.skeleton.x = 0; ctx.skeleton.y = 0; } },
      { type: 'hint', text: 'Inherit move 1 lets physics see the full drag; 0 hides it (Skeleton.physicsTranslate).' },
    ],
    setup(ctx) {
      for (const [track, name] of anims) play(ctx, track, name, true);
      ctx.vars.drag = { x: 0, y: 0, on: false,
        base: ctx.skeleton.physics.map((p) => ({ wind: p.data.setupPose.wind, gravity: p.data.setupPose.gravity })) } satisfies Drag;
    },
    update(ctx) {
      const d = ctx.vars.drag as Drag, p = ctx.pointer, sk = ctx.skeleton;
      if (!p.down) { d.on = false; return; }
      if (d.on) {
        const dx = p.x - d.x, dy = p.y - d.y;
        sk.x += dx;
        sk.y += dy;
        const hide = 1 - Number(ctx.values.inherit);
        if (hide) sk.physicsTranslate(-dx * hide, -dy * hide);
      }
      d.x = p.x; d.y = p.y; d.on = true;
    },
  };
}

function world(ctx: ExampleCtx) {
  const base = (ctx.vars.drag as Drag).base;
  ctx.skeleton.physics.forEach((p, i) => {
    p.data.setupPose.wind = base[i].wind + Number(ctx.values.wind);
    p.data.setupPose.gravity = base[i].gravity + Number(ctx.values.gravity);
  });
}

export const physicsScarf = physicsExample('physics-scarf', 'Physics: scarf', 'ronin',
  [[0, 'idle']], 'Ronin\'s scarf is a three-bone physics chain, softer toward the tip.');
export const physicsTail = physicsExample('physics-tail', 'Physics: tail, mane and ears', 'ember',
  [[0, 'idle']], 'Ember\'s tail chain, mane and ears are physics constraints.');
export const physicsWings = physicsExample('physics-wings', 'Physics: antennae and wing tips', 'mothra',
  [[0, 'idle']], 'Mothra\'s antennae and wing tips trail with physics while she hovers.');
export const physicsSerpent = physicsExample('physics-serpent', 'Physics: serpent tail', 'zephyr',
  [[0, 'idle']], 'The back six links of Zephyr\'s chain and both whiskers are physics, softer toward the tips.');
