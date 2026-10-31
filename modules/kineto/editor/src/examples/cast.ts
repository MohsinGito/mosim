import { play, queue } from './helpers';
import { emberFx } from './ember-fx';
import { gloopFx } from './gloop-fx';
import { mothraFx } from './mothra-fx';
import { roninFx } from './ronin-fx';
import { zephyrFx } from './zephyr-fx';
import type { Control, Example, ExampleCtx, ExampleFx } from './types';

const MIX_S = 0.2;
/** One-shots that end the scene: they hold their last pose instead of returning to the loop. */
const ENDS_ON = ['death'];
const LOOPS = ['walk', 'run', 'fly', 'talk', 'slither'];

/** A Kineto character: click an animation to crossfade to it; one-shots return to the loop. `fx`: showcase effects. */
function castExample(id: string, title: string, loop: string, about: string, controls: Control[] = [],
  fx: ExampleFx = {}): Example {
  const go = (ctx: ExampleCtx, name: string) => {
    const mix = Number(ctx.values.mix);
    const once = name !== loop && !LOOPS.includes(name);
    play(ctx, 0, name, !once, mix);
    if (once && !ENDS_ON.includes(name)) queue(ctx, 0, loop, true);
  };
  return {
    id, title, group: 'Kineto', skeleton: id, about,
    controls: [
      { type: 'select', id: 'anim', label: 'Animation', value: loop, options: (ctx) => ctx.data.animations.map((a) => a.name),
        change: go },
      { type: 'slider', id: 'mix', label: 'Mix (s)', min: 0, max: 1, step: 0.01, value: MIX_S },
      ...controls,
    ],
    setup(ctx) { play(ctx, 0, loop, true); fx.setup?.(ctx); },
    update: fx.update,
    afterApply: fx.afterApply,
    draw: fx.draw,
  };
}

const RONIN_HATS = ['(none)', 'straw', 'oni_mask'];

export const ronin = castExample('ronin', 'Ronin: cinematic ninja', 'idle',
  'Biped with leg IK, a one-hand katana and a physics scarf. Ready stance, charge run, a three-cut combo (rising cut, '
  + 'lunge, leaping smash), iaido quickdraw (3-frame dash, freeze, flick, hop home), hit, and a kneel-and-fall death. '
  + 'Mix and match skins: armor plus a hat. The skeleton is motion only: blade trails, slash flashes with hitstop, the '
  + 'cut line, dust, the visor glow and the shadow are this example\'s effects, cued by its events '
  + '(swish, hit, dash, focus, flick, step, jump, land, hurt, plant, fade).', [
    { type: 'toggle', id: 'armor', label: 'Armor', value: false, change: (ctx) => roninSkins(ctx) },
    { type: 'select', id: 'hat', label: 'Hat', options: RONIN_HATS, value: '(none)', change: (ctx) => roninSkins(ctx) },
  ], roninFx);

function roninSkins(ctx: ExampleCtx) {
  const skins = [ctx.values.armor ? 'armor' : '', ctx.values.hat === '(none)' ? '' : String(ctx.values.hat)].filter(Boolean);
  ctx.setSkins(skins);
}

export const ember = castExample('ember', 'Ember: four-legged IK', 'idle',
  'Quadruped with leg IK and paw bones; mane and tail flames are physics chains. Idle, trot, cheetah gallop, fire bite, '
  + 'hit, howl, death. The skeleton is motion only: embers, fire burst, glow and flashes are this example\'s effects, '
  + 'cued by its events (fire, hurt, flare, extinguish).', [], emberFx);

export const mothra = castExample('mothra', 'Mothra: wings, a staff and spells', 'idle',
  'Flyer: wings are weighted meshes over 3-bone chains that fold toward the camera on the upstroke; antennae and dangling '
  + 'legs are physics. Hover, forward flight, lantern spell, staff swing, hit, death, staff-twirl victory. The skeleton is '
  + 'motion only: lantern light, wing dust, the spell orb, trails, sparkles and the shadow are this example\'s effects, '
  + 'cued by its events (flap, gather, release, swing, hit, hurt, fall, land, plant, fade, twirl, cheer).', [], mothraFx);

export const gloop = castExample('gloop', 'Gloop: one image, all jelly', 'idle',
  'Body and noodle arms are ONE image: a weighted mesh over 13 bones, with physics on the jelly, arms and crown. '
  + 'Idle, bouncy walk, hop, stretch punch, hit, melt death, crown-toss victory, talk. The skeleton is motion only: '
  + 'drops, splats, the puddle, flashes and sparkles are this example\'s effects, cued by its events '
  + '(step, land, hit, hurt, melt, toss, catch).', [], gloopFx);

export const zephyr = castExample('zephyr', 'Zephyr: storm serpent', 'idle',
  'One long mesh over a 9-bone chain laid on the body\'s centerline; the back half and the 4-bone whiskers are physics. '
  + 'Hover, swimming flight, lightning lunge with a hitstop bite, thunder breath, a full loop-the-loop with the body '
  + 'curled into a ring, hit, a fall-from-the-sky death, victory roar. Path skin + slither: control bones bend a path '
  + 'the body follows. The skeleton is motion only: the bolt, charge arcs, bite flash, speed ghosts, cloud wisps, '
  + 'shockwaves and the dissolve are this example\'s effects, cued by its events (dash, bite, gather, thunder, whoosh, '
  + 'apex, hurt, land, fade, roar).', [
    { type: 'toggle', id: 'path', label: 'Path skin', value: false,
      change: (ctx, v) => ctx.setSkins(v ? ['default', 'path'] : []) },
  ], zephyrFx);
