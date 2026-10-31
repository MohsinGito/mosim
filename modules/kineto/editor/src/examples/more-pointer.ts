import type { Bone } from '../../../engine/core/Bone';
import { IkConstraint } from '../../../engine/core/IkConstraint';
import { placeBone, play, queue } from './helpers';
import type { Example, ExampleCtx } from './types';

interface Eye { bone: Bone; ox: number; oy: number }

/** Eye bones move toward the pointer within a radius, eased at a max speed. */
export const eyes: Example = {
  id: 'eyes',
  title: 'Eyes follow the pointer',
  group: 'More examples',
  skeleton: 'gloop',
  pointer: true,
  about: 'Gloop\'s eyes bone moves from its rest position toward the pointer, at most `radius` away, at a capped speed. '
    + 'The offset is applied after the animation, so blinks still play.',
  controls: [
    { type: 'slider', id: 'radius', label: 'Radius', min: 0, max: 80, step: 1, value: 40 },
    { type: 'slider', id: 'speed', label: 'Speed', min: 50, max: 2000, step: 10, value: 600 },
  ],
  setup(ctx) {
    play(ctx, 0, 'idle', true);
    ctx.vars.eyes = ['eyes'].map((n) => ctx.skeleton.findBone(n)).filter((b): b is Bone => !!b)
      .map((bone): Eye => ({ bone, ox: 0, oy: 0 }));
  },
  update(ctx, dt) {
    const list = ctx.vars.eyes as Eye[], sk = ctx.skeleton;
    if (!list.length) return;
    const cx = list.reduce((s, e) => s + e.bone.appliedPose.worldX, 0) / list.length;
    const cy = list.reduce((s, e) => s + e.bone.appliedPose.worldY, 0) / list.length;
    let dx = ctx.pointer.x - cx, dy = ctx.pointer.y - cy;
    const scale = Math.max(Math.abs(sk.scaleX), 1e-3) * 200, len = Math.hypot(dx, dy) / scale;
    if (len > 1) { dx /= len; dy /= len; }
    const r = Number(ctx.values.radius), step = Number(ctx.values.speed) * dt;
    for (const e of list) {
      const tx = (dx / scale) * r, ty = (dy / scale) * r;
      const mx = tx - e.ox, my = ty - e.oy, m = Math.hypot(mx, my);
      const k = m > step ? step / m : 1;
      e.ox += mx * k; e.oy += my * k;
    }
  },
  afterApply(ctx) {
    for (const e of ctx.vars.eyes as Eye[]) { e.bone.pose.x += e.ox; e.bone.pose.y += e.oy; }
  },
};

const AIM_RATE = 6;

/** The aim IK constraint points the sword arm at the crosshair bone, which follows the pointer. */
export const aim: Example = {
  id: 'aim',
  title: 'Aim at the pointer',
  group: 'More examples',
  skeleton: 'ronin',
  pointer: true,
  about: 'Ronin\'s "aim" IK constraint bends the sword arm to the crosshair bone. Each frame the crosshair bone is moved '
    + 'to the pointer and the constraint\'s mix is set after the animations apply. Click for the combo: the mix fades '
    + 'out while it plays, so the animation owns the arm, and back in after.',
  controls: [
    { type: 'select', id: 'body', label: 'Body', options: ['idle', 'run'], value: 'idle',
      change: (ctx, v) => play(ctx, 0, v, true) },
    { type: 'slider', id: 'max', label: 'Aim mix', min: 0, max: 1, step: 0.01, value: 1 },
  ],
  setup(ctx) {
    ctx.state.data.defaultMix = 0.2;
    play(ctx, 0, 'idle', true);
    ctx.vars.down = false;
    ctx.vars.mix = 1;
  },
  update(ctx, dt) {
    if (ctx.pointer.down && !ctx.vars.down) slash(ctx);
    ctx.vars.down = ctx.pointer.down;
    const target = ctx.state.getTrack(0)?.animation?.name === 'combo' ? 0 : Number(ctx.values.max);
    const mix = ctx.vars.mix as number;
    ctx.vars.mix = mix + (target - mix) * Math.min(1, AIM_RATE * dt);
  },
  afterApply(ctx) {
    const cross = ctx.skeleton.findBone('crosshair'), ik = ctx.skeleton.findConstraint('aim', IkConstraint);
    if (cross && ctx.pointer.inside) placeBone(ctx, cross, ctx.pointer.x, ctx.pointer.y);
    if (ik) ik.pose.mix = ctx.pointer.inside ? (ctx.vars.mix as number) : 0;
  },
  draw(ctx, d) { if (ctx.pointer.inside) d.crosshair(ctx.pointer.x, ctx.pointer.y); },
};

function slash(ctx: ExampleCtx) {
  if (!play(ctx, 0, 'combo', false)) return;
  queue(ctx, 0, String(ctx.values.body), true);
}
