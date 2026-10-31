import type { Bone } from '../../../engine/core/Bone';
import type { WorldDraw } from '../view/world-draw';
import { fxImage, type FxImage } from './helpers';
import type { ExampleCtx, ExampleFx } from './types';

const MAX_DROPS = 160;
const GRAVITY = -2200;
const DROP_SCALE: [number, number] = [0.35, 0.8];
const DROP_GROUND_S = 0.5;
const SPLAT_GROW_S = 0.12, SPLAT_LIFE_S = 0.9, PUDDLE_GROW_S = 0.9;
const DRIP_EVERY_S: [number, number] = [0.9, 2.2];
const ARM_TIPS = ['arm_f_3', 'arm_b_3'];
const TINT_SLOTS = ['body', 'eyes', 'mouth'];
const FLASH_S = 0.28, FLASH_RGB = [1, 0.55, 0.6];
const GLINT_EVERY_S = 1.6, SPARKLE_S = 0.6;

interface Drop { x: number; y: number; vx: number; vy: number; age: number; ground: number; scale: number }
interface Splat { x: number; age: number; scale: number; puddle: boolean }
interface Spark { x: number; y: number; age: number; life: number; size: number }

interface FxState {
  drops: Drop[];
  live: number;
  splats: Splat[];
  sparks: Spark[];
  flash: number;
  nextDrip: number;
  nextGlint: number;
  drop: FxImage | null;
  splat: FxImage | null;
}

const rand = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);
const fx = (ctx: ExampleCtx) => ctx.vars.fx as FxState;
const bone = (ctx: ExampleCtx, name: string) => ctx.skeleton.findBone(name)!;
const tip = (b: Bone): [number, number] => {
  const p = b.appliedPose;
  return [p.worldX + p.a * b.data.length, p.worldY + p.c * b.data.length];
};

function spray(s: FxState, x: number, y: number, n: number, vx: [number, number], vy: [number, number]) {
  for (let i = 0; i < n && s.live < MAX_DROPS; i++) {
    const d = s.drops[s.live++];
    d.x = x + rand([-20, 20]); d.y = y + rand([-10, 10]); d.vx = rand(vx); d.vy = rand(vy);
    d.age = 0; d.ground = 0; d.scale = rand(DROP_SCALE);
  }
}

function sparkle(s: FxState, x: number, y: number, n: number, spread: number) {
  for (let i = 0; i < n; i++) {
    s.sparks.push({ x: x + rand([-spread, spread]), y: y + rand([-spread, spread]) * 0.6, age: 0,
      life: rand([SPARKLE_S * 0.6, SPARKLE_S]), size: rand([10, 22]) });
  }
}

function crownPoint(ctx: ExampleCtx): [number, number] {
  const c = bone(ctx, 'crown'), [tx, ty] = tip(c), p = c.appliedPose;
  return [(p.worldX + tx) / 2, (p.worldY + ty) / 2];
}

function onEvent(ctx: ExampleCtx, name: string) {
  const s = fx(ctx), base = bone(ctx, 'base').appliedPose.worldX;
  if (name === 'land') {
    s.splats.push({ x: base, age: 0, scale: 1, puddle: false });
    spray(s, base - 250, 30, 8, [-700, -200], [300, 900]);
    spray(s, base + 250, 30, 8, [200, 700], [300, 900]);
  } else if (name === 'step') {
    s.splats.push({ x: base - 60, age: 0, scale: 0.45, puddle: false });
    spray(s, base - 200, 20, 4, [-500, -150], [150, 450]);
  } else if (name === 'hit') {
    const [x, y] = tip(bone(ctx, 'arm_f_3'));
    spray(s, x, y, 16, [-300, 700], [-200, 800]);
  } else if (name === 'hurt') {
    s.flash = FLASH_S;
    const [x, y] = tip(bone(ctx, 'top'));
    spray(s, x + 120, y - 120, 12, [-900, -250], [100, 700]);
  } else if (name === 'melt') {
    s.splats.push({ x: base, age: 0, scale: 1.25, puddle: true });
    spray(s, base, 120, 10, [-600, 600], [200, 700]);
  } else if (name === 'toss' || name === 'catch') {
    const [x, y] = crownPoint(ctx);
    sparkle(s, x, y, name === 'catch' ? 14 : 8, 160);
  }
}

/** Gloop's effects, drawn by the example on top of the skeleton: slime drops and drips, splats, a melt puddle, a hurt flash, crown sparkles. */
export const gloopFx: ExampleFx = {
  setup(ctx) {
    const s: FxState = {
      drops: Array.from({ length: MAX_DROPS }, () => ({ x: 0, y: 0, vx: 0, vy: 0, age: 0, ground: 0, scale: 1 })),
      live: 0, splats: [], sparks: [], flash: 0, nextDrip: rand(DRIP_EVERY_S), nextGlint: GLINT_EVERY_S,
      drop: null, splat: null,
    };
    ctx.vars.fx = s;
    fxImage('gloop', 'droplet.png').then((img) => { s.drop = img; });
    fxImage('gloop', 'splat.png').then((img) => { s.splat = img; });
    ctx.state.addListener({ event: (_e, ev) => onEvent(ctx, ev.data.name) });
  },

  update(ctx, dt) {
    const s = fx(ctx), anim = ctx.state.getTrack(0)?.animation?.name;
    if (anim !== 'death') s.splats = s.splats.filter((p) => !p.puddle);
    if (ctx.time >= s.nextDrip && anim !== 'death') {
      const [x, y] = tip(bone(ctx, ARM_TIPS[Math.floor(Math.random() * ARM_TIPS.length)]));
      spray(s, x, y, 1, [-30, 30], [-60, 0]);
      s.nextDrip = ctx.time + rand(DRIP_EVERY_S);
    }
    if (ctx.time >= s.nextGlint && anim !== 'death') {
      const [x, y] = crownPoint(ctx);
      sparkle(s, x, y, 1, 120);
      s.nextGlint = ctx.time + GLINT_EVERY_S;
    }
    for (let i = 0; i < s.live; i++) {
      const d = s.drops[i];
      d.age += dt;
      if (d.ground >= DROP_GROUND_S) { s.drops[i--] = s.drops[--s.live]; s.drops[s.live] = d; continue; }
      if (d.ground > 0 || d.y <= 0) { d.y = 0; d.ground += dt; continue; }
      d.vy += GRAVITY * dt;
      d.x += d.vx * dt; d.y += d.vy * dt;
    }
    for (const p of s.splats) p.age += dt;
    s.splats = s.splats.filter((p) => p.puddle || p.age < SPLAT_LIFE_S);
    for (const k of s.sparks) k.age += dt;
    s.sparks = s.sparks.filter((k) => k.age < k.life);
    s.flash = Math.max(0, s.flash - dt);
  },

  afterApply(ctx) {
    const k = fx(ctx).flash / FLASH_S;
    for (const n of TINT_SLOTS) {
      ctx.skeleton.findSlot(n)?.pose.color.set(1 + (FLASH_RGB[0] - 1) * k, 1 + (FLASH_RGB[1] - 1) * k, 1 + (FLASH_RGB[2] - 1) * k, 1);
    }
  },

  draw(ctx, d: WorldDraw) {
    const s = fx(ctx);
    if (s.splat) {
      const img = s.splat.image, pivot: [number, number] = [img.width / 2, img.height * 0.6];
      for (const p of s.splats) {
        const grow = Math.min(1, p.age / (p.puddle ? PUDDLE_GROW_S : SPLAT_GROW_S));
        const scale = p.scale * (0.4 + 0.6 * (1 - (1 - grow) ** 3));
        const alpha = p.puddle ? 1 : 1 - Math.max(0, (p.age - SPLAT_GROW_S) / (SPLAT_LIFE_S - SPLAT_GROW_S)) ** 2;
        d.image(img, p.x, 0, pivot, scale, 0, alpha);
      }
    }
    if (s.drop) {
      const img = s.drop.image, pivot: [number, number] = [img.width / 2, img.height * 0.65];
      for (let i = 0; i < s.live; i++) {
        const p = s.drops[i], squash = 1 - p.ground / DROP_GROUND_S;
        // The art points up: turn the point against the velocity so drops trail their tails.
        const rot = p.ground > 0 ? 0 : (Math.atan2(-p.vy, -p.vx) * 180) / Math.PI - 90;
        d.image(img, p.x, p.y, pivot, p.scale * (p.ground > 0 ? 0.6 + 0.4 * squash : 1), rot, Math.min(1, squash * 1.5));
      }
    }
    for (const k of s.sparks) {
      const t = k.age / k.life, a = Math.sin(t * Math.PI), r = k.size * (0.6 + 0.8 * a);
      d.glow(k.x, k.y, r * 2.4, '255,214,90', 0.35 * a);
      d.line(k.x - r, k.y, k.x + r, k.y, `rgba(255,250,220,${0.9 * a})`, 2);
      d.line(k.x, k.y - r, k.x, k.y + r, `rgba(255,250,220,${0.9 * a})`, 2);
    }
  },
};
