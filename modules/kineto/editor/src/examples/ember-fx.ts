import type { Bone } from '../../../engine/core/Bone';
import { Physics } from '../../../engine/core/Physics';
import { Skeleton } from '../../../engine/core/Skeleton';
import type { WorldDraw } from '../view/world-draw';
import { fxImage, type FxImage } from './helpers';
import type { ExampleCtx, ExampleFx } from './types';

const MAX_EMBERS = 220;
const EMBER_LIFE_S: [number, number] = [1.1, 2.1];
const EMBER_RISE: [number, number] = [50, 130];
const EMBER_SIZE: [number, number] = [4, 9];
/** Embers per second and the wind that trails them back, per animation (in-place cycles fake forward speed). */
const EMBER_RATE: Record<string, { rate: number; wind: number }> = {
  idle: { rate: 9, wind: 0 }, walk: { rate: 16, wind: -160 }, run: { rate: 34, wind: -460 },
  attack: { rate: 10, wind: 0 }, hit: { rate: 6, wind: 0 }, howl: { rate: 14, wind: 0 }, death: { rate: 6, wind: 0 },
};
const SOURCES = ['mane_3', 'mane_2', 'tail_4', 'tail_3'];
const BODY_SLOTS = ['body', 'head', 'jaw', 'leg_fl', 'leg_fr', 'leg_bl', 'leg_br', 'ear_l', 'ear_r', 'eyes'];
const FLAME_SLOTS = ['mane', 'tail'];
const GLOW_PERIOD_S = 2.4, GLOW_DIM = 0.84;
const BURST_S = 0.42, BURST_GROW_S = 0.16, BURST_SCALE: [number, number, number] = [0.35, 3.2, 3.9];
const FLASH_S = 0.3, FLASH_RGB = [1, 0.5, 0.45];
const ASH_IN_S = 1.3, ASH_OUT_S = 0.4, ASH_BODY = [0.34, 0.3, 0.3, 1], ASH_FLAME = [0.6, 0.42, 0.36, 0.65];
const FLARE_S = 1.2, FLARE_EMBERS = 50, FIRE_SPARKS = 18, SPARK_LIFE_S: [number, number] = [0.35, 0.7];

interface Ember { x: number; y: number; vx: number; vy: number; age: number; life: number; size: number; seed: number }

interface FxState {
  embers: Ember[];
  live: number;
  spawnDebt: number;
  bursts: number[];
  flash: number;
  flare: number;
  ash: number;
  ashTarget: number;
  burst: FxImage | null;
  mouthSetupRot: number;
}

const rand = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);
const fx = (ctx: ExampleCtx) => ctx.vars.fx as FxState;
const tip = (b: Bone): [number, number] => {
  const p = b.appliedPose;
  return [p.worldX + p.a * b.data.length, p.worldY + p.c * b.data.length];
};

function spawn(s: FxState, x: number, y: number, vx: number, vy: number, life = EMBER_LIFE_S) {
  if (s.live >= MAX_EMBERS) return;
  const e = s.embers[s.live++];
  e.x = x; e.y = y; e.vx = vx; e.vy = vy; e.age = 0;
  e.life = rand(life); e.size = rand(EMBER_SIZE); e.seed = Math.random() * 100;
}

function spawnAt(ctx: ExampleCtx, s: FxState, bone: string, wind: number, speed = 1) {
  const b = ctx.skeleton.findBone(bone);
  if (!b) return;
  const [x, y] = tip(b);
  spawn(s, x + rand([-25, 25]), y + rand([-25, 25]), wind + rand([-30, 30]), rand(EMBER_RISE) * speed);
}

function mouth(ctx: ExampleCtx) {
  const b = ctx.skeleton.findBone('mouth')!;
  return { x: b.appliedPose.worldX, y: b.appliedPose.worldY, rot: b.appliedPose.getWorldRotationX() };
}

function onEvent(ctx: ExampleCtx, name: string) {
  const s = fx(ctx);
  if (name === 'fire') {
    s.bursts.push(0);
    const m = mouth(ctx), dx = Math.cos(((m.rot - s.mouthSetupRot) * Math.PI) / 180);
    for (let i = 0; i < FIRE_SPARKS; i++) spawn(s, m.x, m.y, dx * rand([250, 650]), rand([-120, 220]), SPARK_LIFE_S);
  } else if (name === 'hurt') s.flash = FLASH_S;
  else if (name === 'flare') {
    s.flare = FLARE_S;
    for (let i = 0; i < FLARE_EMBERS; i++) spawnAt(ctx, s, SOURCES[i % 2], 0, rand([1.8, 3]));
  } else if (name === 'extinguish') s.ashTarget = 1;
}

function tint(ctx: ExampleCtx, slots: string[], rgba: number[]) {
  for (const n of slots) ctx.skeleton.findSlot(n)?.pose.color.set(rgba[0], rgba[1], rgba[2], rgba[3]);
}

const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * t);

/** Ember's effects, drawn by the example on top of the skeleton: embers, fire burst, lava glow, hurt flash, ash. */
export const emberFx: ExampleFx = {
  setup(ctx) {
    const probe = new Skeleton(ctx.data);
    probe.setupPose();
    probe.updateWorldTransform(Physics.none);
    const s: FxState = {
      embers: Array.from({ length: MAX_EMBERS }, () => ({ x: 0, y: 0, vx: 0, vy: 0, age: 0, life: 1, size: 1, seed: 0 })),
      live: 0, spawnDebt: 0, bursts: [], flash: 0, flare: 0, ash: 0, ashTarget: 0, burst: null,
      mouthSetupRot: probe.findBone('mouth')!.appliedPose.getWorldRotationX(),
    };
    ctx.vars.fx = s;
    fxImage('ember', 'fire_burst.png').then((img) => { s.burst = img; });
    ctx.state.addListener({
      event: (_e, ev) => onEvent(ctx, ev.data.name),
    });
  },

  update(ctx, dt) {
    const s = fx(ctx);
    const anim = ctx.state.getTrack(0)?.animation?.name ?? 'idle';
    const cfg = EMBER_RATE[anim] ?? EMBER_RATE.idle;
    s.spawnDebt += cfg.rate * (1 - s.ash) * dt;
    for (; s.spawnDebt >= 1; s.spawnDebt--) spawnAt(ctx, s, SOURCES[Math.floor(Math.random() * SOURCES.length)], cfg.wind);
    for (let i = 0; i < s.live; i++) {
      const e = s.embers[i];
      e.age += dt;
      if (e.age >= e.life) { s.embers[i--] = s.embers[--s.live]; s.embers[s.live] = e; continue; }
      e.vx *= 1 - 1.2 * dt;
      e.x += e.vx * dt; e.y += e.vy * dt;
    }
    for (let i = s.bursts.length - 1; i >= 0; i--) if ((s.bursts[i] += dt) >= BURST_S) s.bursts.splice(i, 1);
    s.flash = Math.max(0, s.flash - dt);
    s.flare = Math.max(0, s.flare - dt);
    const rate = s.ashTarget > s.ash ? 1 / ASH_IN_S : 1 / ASH_OUT_S;
    s.ash += Math.sign(s.ashTarget - s.ash) * Math.min(Math.abs(s.ashTarget - s.ash), rate * dt);
  },

  afterApply(ctx) {
    const s = fx(ctx);
    const breath = 0.5 + 0.5 * Math.sin((ctx.time * Math.PI * 2) / GLOW_PERIOD_S);
    const g = Math.min(1, GLOW_DIM + (1 - GLOW_DIM) * breath + s.flare);
    const flash = mix([1, 1, 1], FLASH_RGB, s.flash / FLASH_S);
    const body = mix([g, g, g, 1], ASH_BODY, s.ash).map((v, i) => (i < 3 ? v * flash[i] : v));
    const flame = mix([1, 1, 1, 1], ASH_FLAME, s.ash).map((v, i) => (i < 3 ? v * flash[i] : v));
    tint(ctx, BODY_SLOTS, body);
    tint(ctx, FLAME_SLOTS, flame);
  },

  draw(ctx, d: WorldDraw) {
    const s = fx(ctx);
    for (let i = 0; i < s.live; i++) {
      const e = s.embers[i], t = e.age / e.life;
      const a = Math.min(1, t * 6, (1 - t) * 2.5) * (0.75 + 0.25 * Math.sin(e.age * 18 + e.seed));
      d.glow(e.x, e.y, e.size * 3.2, '255,120,30', 0.35 * a);
      d.glow(e.x, e.y, e.size, '255,225,150', 0.9 * a);
    }
    if (!s.burst) return;
    const m = mouth(ctx);
    for (const t of s.bursts) {
      const grow = Math.min(1, t / BURST_GROW_S), out = Math.max(0, (t - BURST_GROW_S) / (BURST_S - BURST_GROW_S));
      const scale = grow < 1 ? BURST_SCALE[0] + (BURST_SCALE[1] - BURST_SCALE[0]) * (1 - (1 - grow) ** 3)
        : BURST_SCALE[1] + (BURST_SCALE[2] - BURST_SCALE[1]) * out;
      const alpha = 1 - out * out;
      d.glow(m.x, m.y, 45 * scale, '255,140,40', 0.45 * alpha);
      // The burst's base (left edge, mid height) sits on the mouth; it turns with the head from its drawn angle.
      d.image(s.burst.image, m.x, m.y, [0, s.burst.image.height / 2], scale, m.rot - s.mouthSetupRot, alpha, true);
    }
  },
};
