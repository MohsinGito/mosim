import { play } from './helpers';
import type { Example, ExampleCtx } from './types';

const NONE = '(none)';

/** Skin swap, attachment swap and a procedural head turn. */
export const skinsAndAttachments: Example = {
  id: 'skins-attachments',
  title: 'Skins and attachments',
  group: 'More examples',
  skeleton: 'ronin',
  about: 'Toggle the armor skin (same skeleton, different art for torso, arms and thighs). The sword hand swaps '
    + 'attachments with setAttachment: katana grip, fist, or no katana. The head turn is added after the run applies.',
  controls: [
    { type: 'toggle', id: 'armor', label: 'Armor skin', value: false,
      change: (ctx, v) => ctx.setSkins(v ? ['armor'] : []) },
    { type: 'select', id: 'hand', label: 'Sword hand', options: ['katana', 'fist', 'empty'], value: 'katana',
      change: (ctx, v) => hand(ctx, v) },
    { type: 'slider', id: 'head', label: 'Head turn (°)', min: -30, max: 30, step: 0.5, value: 0 },
  ],
  setup(ctx) { play(ctx, 0, 'run', true); },
  afterApply(ctx) {
    const head = ctx.skeleton.findBone('head');
    if (head) head.pose.rotation += Number(ctx.values.head);
  },
};

function hand(ctx: ExampleCtx, v: string) {
  ctx.skeleton.setAttachment('hand_f', v === 'fist' ? 'hand_f--fist' : 'hand_f');
  ctx.skeleton.setAttachment('katana', v === 'katana' ? 'katana' : null);
}

const HATS = [NONE, 'straw', 'oni_mask'];

/** Builds one skin from parts (armor + hat), like a character creator. */
export const mixAndMatch: Example = {
  id: 'mix-and-match',
  title: 'Mix and match: character creator',
  group: 'More examples',
  skeleton: 'ronin',
  about: 'Armor and each hat are their own skins. The editor combines the picked ones into a new runtime skin '
    + '(Skin.addSkin). The Skins list in the inspector shows the same combination.',
  controls: [
    { type: 'toggle', id: 'armor', label: 'Armor', value: true, change: (ctx) => equip(ctx) },
    { type: 'select', id: 'hat', label: 'Hat', options: HATS, value: 'straw', change: (ctx) => equip(ctx) },
    { type: 'select', id: 'anim', label: 'Animation', options: ['idle', 'run', 'combo', 'iaido'], value: 'idle',
      change: (ctx, v) => play(ctx, 0, v, true) },
    { type: 'button', label: 'Random outfit', run: (ctx) => randomize(ctx) },
  ],
  setup(ctx) {
    equip(ctx);
    play(ctx, 0, 'idle', true);
  },
};

function equip(ctx: ExampleCtx) {
  const names = ctx.values.armor ? ['armor'] : [];
  if (ctx.values.hat !== NONE) names.push(String(ctx.values.hat));
  ctx.setSkins(names);
}

function randomize(ctx: ExampleCtx) {
  ctx.set('armor', Math.random() < 0.5);
  ctx.set('hat', HATS[Math.floor(Math.random() * HATS.length)]);
  equip(ctx);
  ctx.log(`armor: ${ctx.values.armor}, hat: ${ctx.values.hat}`);
}
