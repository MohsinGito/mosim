import { axisX, keyDown, keyHit, play } from './helpers';
import type { Example, ExampleCtx } from './types';

const WALK_SPEED = 150, RUN_SPEED = 520, GRAVITY = -6000, JUMP_SPEED = 2300, JUMP_INTERRUPT = 0.5;
const MIN_JUMP_S = 0.5, RUN_TIME_SCALE = 1.8, BOUND_X = 900;
/** Gloop's hop: launch and landing frames at 30 fps. The air part is stretched to the jump's air time. */
const HOP_LAUNCH_S = 11 / 30, HOP_LAND_S = 26 / 30;

type State = 'idle' | 'walk' | 'run' | 'air';
interface Body { vy: number; grounded: boolean; state: State | null; minJumpEnd: number }

/** 5: a platformer state machine driving animations. */
export const platformer: Example = {
  id: 'platformer',
  title: '5 · Platformer controller',
  group: 'Getting started',
  skeleton: 'gloop',
  keys: ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'a', 'd', 'w', ' ', 'Shift'],
  about: 'Arrows or A/D run (hold Shift to walk), Space/Up jumps (release early for a short hop). Run is the walk at '
    + 'a higher timeScale; the jump plays the hop from its launch frame, scaled so it lands when Gloop does.',
  controls: [{ type: 'hint', text: 'Click the viewport first so it has keyboard focus.' }],
  setup(ctx) {
    ctx.state.data.defaultMix = 0.12;
    ctx.vars.body = { vy: 0, grounded: true, state: null, minJumpEnd: 0 } satisfies Body;
  },
  update(ctx, dt) {
    const b = ctx.vars.body as Body, sk = ctx.skeleton, t = ctx.time;
    const x = axisX(ctx), walk = keyDown(ctx, 'Shift');
    if (b.grounded && keyHit(ctx, ' ', 'ArrowUp', 'w')) { b.vy = JUMP_SPEED; b.grounded = false; b.minJumpEnd = t + MIN_JUMP_S; }
    else if (!b.grounded && !keyDown(ctx, ' ', 'ArrowUp', 'w') && t < b.minJumpEnd && b.vy > 0) b.vy *= JUMP_INTERRUPT;
    sk.x = Math.max(-BOUND_X, Math.min(BOUND_X, sk.x + x * (walk ? WALK_SPEED : RUN_SPEED) * dt));
    if (!b.grounded) {
      b.vy += GRAVITY * dt;
      sk.y += b.vy * dt;
      if (sk.y <= 0) { sk.y = 0; b.vy = 0; b.grounded = true; ctx.log('land'); }
    }
    if (x) sk.scaleX = x < 0 ? -1 : 1;
    const next: State = !b.grounded ? 'air' : !x ? 'idle' : walk ? 'walk' : 'run';
    if (next !== b.state) enter(ctx, next, b);
    b.state = next;
  },
};

function enter(ctx: ExampleCtx, to: State, b: Body) {
  if (to !== 'air') {
    const e = play(ctx, 0, to === 'idle' ? 'idle' : 'walk', true);
    if (e) e.timeScale = to === 'run' ? RUN_TIME_SCALE : 1;
    return;
  }
  const e = play(ctx, 0, 'hop', false);
  if (!e) return;
  e.trackTime = HOP_LAUNCH_S;
  e.timeScale = (HOP_LAND_S - HOP_LAUNCH_S) / ((2 * b.vy) / -GRAVITY);
}
