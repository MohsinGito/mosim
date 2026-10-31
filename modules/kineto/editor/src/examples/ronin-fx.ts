import type { Bone } from '../../../engine/core/Bone';
import type { TrackEntry } from '../../../engine/core/animation/TrackEntry';
import type { WorldDraw } from '../view/world-draw';
import { fxImage, type FxImage } from './helpers';
import type { ExampleCtx, ExampleFx } from './types';

const CYAN = '90,240,255', PINK = '255,40,170', WHITE = '255,255,255';
/** Blade samples: katana bone length fractions for the trail's inner and outer edge. */
const BLADE_IN = 0.3, BLADE_OUT = 1;
const TRAIL_S = 0.13, TRAIL_SPEED = 2200;
const HITSTOP_S = 0.07, HITSTOP_SCALE = 0.06;
const SLASH_S = 0.32, SLASH_SCALE = 0.75, SPARKS = 14, SPARK_SPEED: [number, number] = [500, 1300];
const CUT_S = 0.55, CUT_SPLIT_S = 0.18, STREAK_S = 0.3;
const GLINT_S = 0.4, VISOR_PERIOD_S = 2.6, VISOR_FADE_S = 1.2;
const PUFF_S = 0.5, DUST_S = 0.55;
const FLASH_S = 0.25, FLASH_RGB = [1, 0.45, 0.6];
const TINT_SLOTS = ['torso', 'head', 'upperarm_f', 'forearm_f', 'hand_f', 'upperarm_b', 'forearm_b', 'hand_b',
  'thigh_f', 'shin_f', 'foot_f', 'thigh_b', 'shin_b', 'foot_b', 'scarf'];
const SHADOW_W = 420, SHADOW_H = 64, SHADOW_FAR = 420;
const WIND_RATE = 18, WIND_SPEED = 1900;

interface Sample { ix: number; iy: number; ox: number; oy: number; t: number }
interface Particle { x: number; y: number; vx: number; vy: number; age: number; life: number; size: number; rgb: string }
interface Flash { x: number; y: number; rot: number; age: number; scale: number }
interface Cut { x0: number; x1: number; y: number; age: number }

interface FxState {
  trail: Sample[];
  sparks: Particle[];
  puffs: Particle[];
  slashes: Flash[];
  dusts: Flash[];
  glints: Flash[];
  cuts: Cut[];
  dashFrom: number;
  stop: { entry: TrackEntry; left: number } | null;
  windDebt: number;
  flash: number;
  visor: number;
  slash: FxImage | null;
  dust: FxImage | null;
  shadow: HTMLCanvasElement;
}

const rand = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);
const fx = (ctx: ExampleCtx) => ctx.vars.fx as FxState;
const anim = (ctx: ExampleCtx) => ctx.state.getTrack(0)?.animation?.name ?? 'idle';
const facing = (ctx: ExampleCtx) => Math.sign(ctx.skeleton.scaleX) || 1;
const at = (ctx: ExampleCtx, name: string): [number, number] => {
  const p = ctx.skeleton.findBone(name)!.appliedPose;
  return [p.worldX, p.worldY];
};
const along = (b: Bone, k: number): [number, number] => {
  const p = b.appliedPose;
  return [p.worldX + p.a * b.data.length * k, p.worldY + p.c * b.data.length * k];
};
const blade = (ctx: ExampleCtx) => ctx.skeleton.findBone('katana')!;

function sparks(s: FxState, x: number, y: number, n: number, rgb: string, dir = 0, spread = Math.PI) {
  for (let i = 0; i < n; i++) {
    const a = dir + (Math.random() * 2 - 1) * spread, v = rand(SPARK_SPEED);
    s.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 0, life: rand([0.15, 0.35]), size: rand([3, 6]), rgb });
  }
}

function puffs(s: FxState, x: number, n: number, spread: number, speed: number) {
  for (let i = 0; i < n; i++) {
    const dir = i % 2 ? 1 : -1;
    s.puffs.push({ x: x + dir * rand([0, spread]), y: rand([4, 20]), vx: dir * rand([0.3, 1]) * speed, vy: rand([20, 90]),
      age: 0, life: rand([PUFF_S * 0.6, PUFF_S]), size: rand([14, 30]), rgb: '200,190,240' });
  }
}

/** The blade's swing direction from its last two trail samples (radians), or its own angle when still. */
function swingDir(ctx: ExampleCtx, s: FxState) {
  const n = s.trail.length;
  if (n < 2) return (blade(ctx).appliedPose.getWorldRotationX() * Math.PI) / 180;
  const a = s.trail[n - 1], b = s.trail[n - 2];
  return Math.atan2(a.oy - b.oy, a.ox - b.ox);
}

function onEvent(ctx: ExampleCtx, name: string) {
  const s = fx(ctx), k = blade(ctx), [hx] = at(ctx, 'hip');
  if (name === 'hit') {
    const [x, y] = along(k, 0.75), dir = swingDir(ctx, s);
    s.slashes.push({ x, y, rot: (dir * 180) / Math.PI, age: 0, scale: anim(ctx) === 'iaido' ? 1.4 : 1 });
    sparks(s, x, y, SPARKS, Math.random() < 0.5 ? CYAN : PINK, dir, 0.9);
    const e = ctx.state.getTrack(0);
    if (e) {
      if (s.stop) s.stop.entry.timeScale = 1;
      e.timeScale = HITSTOP_SCALE;
      s.stop = { entry: e, left: HITSTOP_S };
    }
    if (anim(ctx) === 'iaido') s.cuts.push({ x0: s.dashFrom - 260 * facing(ctx), x1: x + 420 * facing(ctx), y, age: 0 });
  } else if (name === 'dash') {
    s.dashFrom = hx;
    puffs(s, hx, 12, 120, 500);
  } else if (name === 'focus') {
    const [ex, ey] = at(ctx, 'eyes');
    s.glints.push({ x: ex + 30 * facing(ctx), y: ey, rot: 0, age: 0, scale: 1 });
  } else if (name === 'step') puffs(s, hx, 4, 90, 160);
  else if (name === 'jump' || name === 'land') {
    s.dusts.push({ x: hx, y: 0, rot: 0, age: 0, scale: name === 'land' ? 1.2 : 0.9 });
    puffs(s, hx, name === 'land' ? 16 : 8, 140, 420);
  } else if (name === 'plant') {
    const [x, y] = along(k, 1);
    sparks(s, x, y, 18, CYAN, Math.PI / 2, 1.2);
    puffs(s, x, 8, 60, 260);
  } else if (name === 'flick') {
    const [x, y] = along(k, 1);
    sparks(s, x, y, 10, CYAN, swingDir(ctx, s), 0.5);
  } else if (name === 'hurt') {
    const [cx, cy] = at(ctx, 'chest');
    s.flash = FLASH_S;
    sparks(s, cx + 60 * facing(ctx), cy, 12, PINK);
  } else if (name === 'fade') s.visor = 0;
}

function makeShadow(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = SHADOW_W; c.height = SHADOW_H;
  const g = c.getContext('2d')!;
  g.scale(1, SHADOW_H / SHADOW_W);
  const grad = g.createRadialGradient(SHADOW_W / 2, SHADOW_W / 2, 0, SHADOW_W / 2, SHADOW_W / 2, SHADOW_W / 2);
  grad.addColorStop(0, 'rgba(10,4,24,0.6)');
  grad.addColorStop(1, 'rgba(10,4,24,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, SHADOW_W, SHADOW_W);
  return c;
}

const age = <T extends { age: number }>(list: T[], dt: number, life: (t: T) => number) => {
  for (const t of list) t.age += dt;
  return list.filter((t) => t.age < life(t));
};

/** Ronin's effects, drawn by the example on top of the skeleton: blade trails, slash flashes with hitstop, the iaido
 * cut line, dust, the visor glow and the hurt flash. The skeleton holds motion and events only. */
export const roninFx: ExampleFx = {
  setup(ctx) {
    const s: FxState = {
      trail: [], sparks: [], puffs: [], slashes: [], dusts: [], glints: [], cuts: [], dashFrom: 0,
      stop: null, windDebt: 0, flash: 0, visor: 1, slash: null, dust: null, shadow: makeShadow(),
    };
    ctx.vars.fx = s;
    fxImage('ronin', 'slash.png').then((img) => { s.slash = img; });
    fxImage('ronin', 'dust.png').then((img) => { s.dust = img; });
    ctx.state.addListener({ event: (_e, ev) => onEvent(ctx, ev.data.name) });
  },

  update(ctx, dt) {
    const s = fx(ctx), name = anim(ctx);
    if (s.stop && (s.stop.left -= dt) <= 0) { s.stop.entry.timeScale = 1; s.stop = null; }
    if (name !== 'death') s.visor = Math.min(1, s.visor + dt / VISOR_FADE_S);
    if (name === 'run') {
      const [hx, hy] = at(ctx, 'hip'), f = facing(ctx);
      for (s.windDebt += WIND_RATE * dt; s.windDebt >= 1; s.windDebt--) {
        s.sparks.push({ x: hx + rand([-40, 200]) * f, y: hy + rand([-300, 320]), vx: -WIND_SPEED * f * rand([0.7, 1.2]), vy: 0,
          age: 0, life: 0.25, size: 2, rgb: Math.random() < 0.5 ? CYAN : WHITE });
      }
    }
    for (const p of s.sparks) { p.vx *= 1 - 3 * dt; p.vy = p.vy * (1 - 3 * dt) - 900 * dt * (p.size > 2 ? 1 : 0); p.x += p.vx * dt; p.y += p.vy * dt; }
    for (const p of s.puffs) { p.vx *= 1 - 4 * dt; p.vy *= 1 - 3 * dt; p.x += p.vx * dt; p.y += p.vy * dt; }
    s.sparks = age(s.sparks, dt, (p) => p.life);
    s.puffs = age(s.puffs, dt, (p) => p.life);
    s.slashes = age(s.slashes, dt, () => SLASH_S);
    s.dusts = age(s.dusts, dt, () => DUST_S);
    s.glints = age(s.glints, dt, () => GLINT_S);
    s.cuts = age(s.cuts, dt, () => CUT_S);
    s.flash = Math.max(0, s.flash - dt);
  },

  afterApply(ctx) {
    const s = fx(ctx), k = s.flash / FLASH_S;
    for (const n of TINT_SLOTS) {
      ctx.skeleton.findSlot(n)?.pose.color.set(1 + (FLASH_RGB[0] - 1) * k, 1 + (FLASH_RGB[1] - 1) * k, 1 + (FLASH_RGB[2] - 1) * k, 1);
    }
  },

  draw(ctx, d: WorldDraw) {
    const s = fx(ctx), [hx] = at(ctx, 'hip'), lift = ctx.skeleton.findBone('root')!.appliedPose.worldY;
    const near = Math.max(0, 1 - lift / SHADOW_FAR);
    d.image(s.shadow, hx, 0, [SHADOW_W / 2, SHADOW_H / 2], 0.55 + 0.45 * near, 0, 0.4 + 0.6 * near);

    // Blade trail: a ribbon between the blade's inner and outer edge over the last TRAIL_S, brighter when fast.
    const k = blade(ctx), [ix, iy] = along(k, BLADE_IN), [ox, oy] = along(k, BLADE_OUT);
    s.trail.push({ ix, iy, ox, oy, t: ctx.time });
    while (s.trail.length > 2 && ctx.time - s.trail[0].t > TRAIL_S) s.trail.shift();
    for (let i = 1; i < s.trail.length; i++) {
      const a = s.trail[i - 1], b = s.trail[i], dtS = Math.max(1e-3, b.t - a.t);
      const speed = Math.hypot(b.ox - a.ox, b.oy - a.oy) / dtS;
      const v = Math.min(1, speed / TRAIL_SPEED) * Math.max(0, 1 - (ctx.time - b.t) / TRAIL_S);
      if (v < 0.03) continue;
      const mid = (p: Sample, f: number) => [p.ix + (p.ox - p.ix) * f, p.iy + (p.oy - p.iy) * f];
      d.fill([a.ix, a.iy, a.ox, a.oy, b.ox, b.oy, b.ix, b.iy], `rgba(${PINK},${0.22 * v})`, true);
      const [ax, ay] = mid(a, 0.55), [bx, by] = mid(b, 0.55);
      d.fill([ax, ay, a.ox, a.oy, b.ox, b.oy, bx, by], `rgba(${CYAN},${0.42 * v})`, true);
      d.line(a.ox, a.oy, b.ox, b.oy, `rgba(${WHITE},${0.9 * v})`, 4 * v + 1);
    }

    for (const c of s.cuts) {
      const t = c.age / CUT_S, grow = Math.min(1, c.age / 0.06), split = Math.max(0, c.age - CUT_SPLIT_S) * 90;
      const x1 = c.x0 + (c.x1 - c.x0) * grow, a = 1 - t * t;
      d.glow((c.x0 + x1) / 2, c.y, Math.abs(x1 - c.x0) * 0.35, CYAN, 0.25 * a);
      d.line(c.x0, c.y + split, x1, c.y + split, `rgba(${CYAN},${0.8 * a})`, 10 * a);
      d.line(c.x0, c.y - split, x1, c.y - split, `rgba(${PINK},${0.8 * a})`, 10 * a);
      d.line(c.x0, c.y, x1, c.y, `rgba(${WHITE},${a})`, 3 * (1 - t));
    }

    if (s.slash) {
      const img = s.slash.image;
      for (const f of s.slashes) {
        const t = f.age / SLASH_S, grow = 1 - (1 - Math.min(1, t * 2.5)) ** 3;
        d.glow(f.x, f.y, 220 * f.scale * grow, WHITE, 0.5 * (1 - t));
        d.image(img, f.x, f.y, [img.width / 2, img.height / 2], SLASH_SCALE * f.scale * (0.5 + 0.7 * grow), f.rot, 1 - t * t, true);
      }
    }

    if (s.dust) {
      const img = s.dust.image;
      for (const f of s.dusts) {
        const t = f.age / DUST_S;
        d.image(img, f.x, f.y, [img.width / 2, img.height * 0.8], f.scale * (0.8 + 0.6 * t), 0, (1 - t) * 0.9);
      }
    }
    for (const p of s.puffs) {
      const t = p.age / p.life;
      d.glow(p.x, p.y, p.size * (1 + t), p.rgb, 0.45 * (1 - t));
    }

    for (const p of s.sparks) {
      const t = p.age / p.life, a = 1 - t;
      d.line(p.x, p.y, p.x - p.vx * 0.03, p.y - p.vy * 0.03, `rgba(${p.rgb},${a})`, p.size);
    }

    const [ex, ey] = at(ctx, 'eyes'), pulse = 0.5 + 0.5 * Math.sin((ctx.time * Math.PI * 2) / VISOR_PERIOD_S);
    d.glow(ex + 10 * facing(ctx), ey, 70 + 20 * pulse, CYAN, (0.25 + 0.15 * pulse) * s.visor);
    for (const g of s.glints) {
      const t = g.age / GLINT_S, a = Math.sin(t * Math.PI), r = 90 * g.scale * a;
      d.glow(g.x, g.y, r, WHITE, 0.7 * a);
      d.line(g.x - r * 1.6, g.y, g.x + r * 1.6, g.y, `rgba(${WHITE},${a})`, 3);
      d.line(g.x, g.y - r * 0.8, g.x, g.y + r * 0.8, `rgba(${WHITE},${a})`, 2);
    }
  },
};
