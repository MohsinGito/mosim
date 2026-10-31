import { axisX, keyHit, play, queue } from './helpers';
import type { Example, ExampleCtx } from './types';

const RUN_SPEED = 380, BOUND_X = 700;

type Body = 'idle' | 'running' | 'attacking';
interface Model { body: Body; shown: Body | null; left: boolean; attack: string; until: number }

/** 4: input → model → view. The model holds state; the view only turns state changes into animations. */
export const objectOriented: Example = {
  id: 'object-oriented',
  title: '4 · Model, view, input',
  group: 'Getting started',
  skeleton: 'ronin',
  keys: ['ArrowLeft', 'ArrowRight', 'a', 'd', ' '],
  pointer: true,
  about: 'Arrows or A/D run, click for the combo, Space for the iaido. The model locks movement until the attack\'s '
    + 'duration has passed; the view plays the attack once and queues idle behind it.',
  controls: [{ type: 'hint', text: 'Click the viewport first so it has keyboard focus.' }],
  setup(ctx) {
    ctx.state.data.defaultMix = 0.15;
    ctx.vars.model = { body: 'idle', shown: null, left: false, attack: '', until: 0 } satisfies Model;
  },
  update(ctx, dt) {
    const m = ctx.vars.model as Model, sk = ctx.skeleton;
    if (m.body === 'attacking') {
      if (ctx.time < m.until) return view(ctx, m);
      m.body = 'idle';
    }
    const dir = axisX(ctx);
    if (dir) m.left = dir < 0;
    m.body = dir ? 'running' : 'idle';
    if (ctx.pointer.down) attack(ctx, m, 'combo');
    else if (keyHit(ctx, ' ')) attack(ctx, m, 'iaido');
    else sk.x = Math.max(-BOUND_X, Math.min(BOUND_X, sk.x + dir * RUN_SPEED * dt));
    view(ctx, m);
  },
};

function attack(ctx: ExampleCtx, m: Model, name: string) {
  const a = ctx.data.findAnimation(name);
  if (!a) return;
  m.body = 'attacking';
  m.attack = name;
  m.until = ctx.time + a.duration;
}

function view(ctx: ExampleCtx, m: Model) {
  ctx.skeleton.scaleX = m.left ? -1 : 1;
  if (m.shown === m.body) return;
  m.shown = m.body;
  if (m.body === 'attacking') {
    play(ctx, 0, m.attack, false);
    queue(ctx, 0, 'idle', true);
  } else play(ctx, 0, m.body === 'running' ? 'run' : 'idle', true);
}
