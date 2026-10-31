import type { Bone } from '../../../engine/core/Bone';
import type { WorldDraw } from '../view/world-draw';
import { fxImage, type FxImage } from './helpers';
import type { ExampleCtx, ExampleFx } from './types';

const MAX_MOTES = 320;
const DUST_RGB = ['120,240,255', '255,120,200', '255,240,210'];
const DUST_LIFE_S: [number, number] = [1.2, 2.4];
const DUST_SIZE: [number, number] = [3, 7];
/** Wing dust per second and the wind that trails it back, per animation (in-place cycles fake forward speed). */
const DUST_RATE: Record<string, { rate: number; wind: number }> = {
  idle: { rate: 10, wind: 0 }, fly: { rate: 26, wind: -420 }, cast: { rate: 8, wind: 0 }, attack: { rate: 8, wind: 0 },
  hit: { rate: 4, wind: 0 }, death: { rate: 2, wind: 0 }, victory: { rate: 18, wind: 0 },
};
const WING_TIPS = ['wing_f_3', 'wing_b_3', 'wing_f_2', 'wing_b_2'];
const FLAP_DUST = 7;
const FIREFLIES = 5, FIREFLY_R = 70;
const LIGHT_RGB = '110,230,255', LIGHT_PERIOD_S = 2.2;
const GLOW_SCALE = 0.32, CHARGE_IN_S = 0.55, CHARGE_OUT_S = 0.25, ABSORB_RATE = 60, ABSORB_R = 280;
const ORB_SPEED = 1500, ORB_LIFE_S = 0.7, ORB_AIM_DEG: [number, number] = [-8, 22];
const BURST_S = 0.45, RING_S = 0.5;
const TRAIL_S = 0.16, TRAIL_SPEED = 1400;
const FLASH_S = 0.28, FLASH_RGB = [1, 0.55, 0.7];
const FADE_S = 1.4, DEAD_RGB = [0.62, 0.62, 0.8];
const TINT_SLOTS = ['wing_b', 'wing_f', 'leg_b', 'leg_f', 'torso', 'arm_b', 'arm_f', 'hand_f', 'head', 'antenna_b', 'antenna_f', 'eyes', 'mouth'];
const SHADOW_W = 360, SHADOW_H = 70, SHADOW_FAR = 400;

interface Mote { x: number; y: number; vx: number; vy: number; age: number; life: number; size: number; seed: number;
  rgb: string; home: boolean; ground: boolean }
interface Star { x: number; y: number; vy: number; age: number; life: number; size: number }
interface Orb { x: number; y: number; vx: number; vy: number; age: number }
interface Burst { x: number; y: number; age: number; scale: number }

interface FxState {
  motes: Mote[];
  live: number;
  dustDebt: number;
  absorbDebt: number;
  stars: Star[];
  orbs: Orb[];
  bursts: Burst[];
  /** Lantern positions with their time: x, y, t. */
  trail: number[];
  charge: number;
  charging: boolean;
  flash: number;
  fade: number;
  faded: boolean;
  glow: FxImage | null;
  sparkles: FxImage | null;
  shadow: HTMLCanvasElement;
  dt: number;
}

const rand = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);
const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const fx = (ctx: ExampleCtx) => ctx.vars.fx as FxState;
const anim = (ctx: ExampleCtx) => ctx.state.getTrack(0)?.animation?.name ?? 'idle';
const tip = (b: Bone): [number, number] => {
  const p = b.appliedPose;
  return [p.worldX + p.a * b.data.length, p.worldY + p.c * b.data.length];
};
const at = (ctx: ExampleCtx, bone: string): [number, number] => {
  const p = ctx.skeleton.findBone(bone)!.appliedPose;
  return [p.worldX, p.worldY];
};

function spawn(s: FxState, x: number, y: number, vx: number, vy: number, o: Partial<Mote> = {}) {
  if (s.live >= MAX_MOTES) return;
  const m = s.motes[s.live++];
  m.x = x; m.y = y; m.vx = vx; m.vy = vy; m.age = 0; m.life = rand(DUST_LIFE_S); m.size = rand(DUST_SIZE);
  m.seed = Math.random() * 100; m.rgb = pick(DUST_RGB); m.home = false; m.ground = false;
  Object.assign(m, o);
}

function wingDust(ctx: ExampleCtx, s: FxState, n: number, wind: number, speed = 1) {
  for (let i = 0; i < n; i++) {
    const [x, y] = tip(ctx.skeleton.findBone(pick(WING_TIPS))!);
    spawn(s, x + rand([-40, 40]), y + rand([-60, 20]), wind + rand([-60, 60]) * speed, rand([-90, 10]) * speed);
  }
}

function stars(s: FxState, x: number, y: number, n: number, spread: number, fall = 0) {
  for (let i = 0; i < n; i++) {
    s.stars.push({ x: x + rand([-spread, spread]), y: y + rand([-spread, spread]) * 0.7, vy: -fall * rand([0.5, 1]),
      age: 0, life: rand([0.5, 1.1]), size: rand([10, 26]) });
  }
}

function onEvent(ctx: ExampleCtx, name: string) {
  const s = fx(ctx), [lx, ly] = at(ctx, 'lantern');
  if (name === 'flap') wingDust(ctx, s, FLAP_DUST, DUST_RATE[anim(ctx)]?.wind ?? 0, 1.6);
  else if (name === 'gather') s.charging = true;
  else if (name === 'release') {
    s.charging = false;
    const staff = ctx.skeleton.findBone('staff')!.appliedPose.getWorldRotationX() - 90;
    const a = (Math.min(ORB_AIM_DEG[1], Math.max(ORB_AIM_DEG[0], staff)) * Math.PI) / 180;
    s.orbs.push({ x: lx, y: ly, vx: Math.cos(a) * ORB_SPEED, vy: Math.sin(a) * ORB_SPEED, age: 0 });
    s.bursts.push({ x: lx, y: ly, age: 0, scale: 1 });
  } else if (name === 'hit') {
    s.bursts.push({ x: lx, y: ly, age: 0, scale: 0.8 });
    for (let i = 0; i < 18; i++) spawn(s, lx, ly, rand([-700, 700]), rand([-500, 700]), { life: rand([0.4, 0.8]) });
  } else if (name === 'hurt') {
    s.flash = FLASH_S;
    wingDust(ctx, s, 24, -260, 3);
  } else if (name === 'land' || name === 'plant') {
    const [hx] = at(ctx, 'hip'), n = name === 'land' ? 26 : 10;
    for (let i = 0; i < n; i++) {
      const dir = i % 2 ? 1 : -1;
      spawn(s, hx + dir * rand([0, 120]), 6, dir * rand([150, 520]), rand([20, 120]),
        { rgb: '200,190,230', size: rand([10, 20]), life: rand([0.6, 1.1]), ground: true });
    }
  } else if (name === 'fade') s.faded = true;
  else if (name === 'twirl') stars(s, lx, ly, 10, 150);
  else if (name === 'cheer') {
    s.bursts.push({ x: lx, y: ly, age: 0, scale: 1.3 });
    stars(s, lx - 200, ly + 100, 26, 360, 160);
  }
}

function makeShadow(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = SHADOW_W; c.height = SHADOW_H;
  const g = c.getContext('2d')!;
  g.scale(1, SHADOW_H / SHADOW_W);
  const grad = g.createRadialGradient(SHADOW_W / 2, SHADOW_W / 2, 0, SHADOW_W / 2, SHADOW_W / 2, SHADOW_W / 2);
  grad.addColorStop(0, 'rgba(8,4,20,0.55)');
  grad.addColorStop(1, 'rgba(8,4,20,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, SHADOW_W, SHADOW_W);
  return c;
}

/** Mothra's effects, drawn by the example on top of the skeleton: lantern light, wing dust, spell orb, trails, sparkles. */
export const mothraFx: ExampleFx = {
  setup(ctx) {
    const s: FxState = {
      motes: Array.from({ length: MAX_MOTES }, () => ({ x: 0, y: 0, vx: 0, vy: 0, age: 0, life: 1, size: 1, seed: 0,
        rgb: DUST_RGB[0], home: false, ground: false })),
      live: 0, dustDebt: 0, absorbDebt: 0, stars: [], orbs: [], bursts: [], trail: [], charge: 0, charging: false,
      flash: 0, fade: 0, faded: false, glow: null, sparkles: null, shadow: makeShadow(), dt: 1 / 60,
    };
    ctx.vars.fx = s;
    fxImage('mothra', 'glow.png').then((img) => { s.glow = img; });
    fxImage('mothra', 'sparkles.png').then((img) => { s.sparkles = img; });
    ctx.state.addListener({ event: (_e, ev) => onEvent(ctx, ev.data.name) });
  },

  update(ctx, dt) {
    const s = fx(ctx), name = anim(ctx), cfg = DUST_RATE[name] ?? DUST_RATE.idle, [lx, ly] = at(ctx, 'lantern');
    s.dt = dt;
    if (name !== 'death') s.faded = false;
    if (name !== 'cast') s.charging = false;
    s.dustDebt += cfg.rate * (1 - s.fade) * dt;
    for (; s.dustDebt >= 1; s.dustDebt--) wingDust(ctx, s, 1, cfg.wind);
    if (s.charging) {
      s.absorbDebt += ABSORB_RATE * dt;
      for (; s.absorbDebt >= 1; s.absorbDebt--) {
        const a = Math.random() * Math.PI * 2;
        spawn(s, lx + Math.cos(a) * ABSORB_R, ly + Math.sin(a) * ABSORB_R, 0, 0,
          { home: true, life: 0.5, rgb: pick([LIGHT_RGB, '255,240,210']) });
      }
    }
    for (let i = 0; i < s.live; i++) {
      const m = s.motes[i];
      m.age += dt;
      if (m.age >= m.life) { s.motes[i--] = s.motes[--s.live]; s.motes[s.live] = m; continue; }
      if (m.home) {
        const k = Math.min(1, (m.age / m.life) ** 2 * 0.5 + dt * 6);
        m.x += (lx - m.x) * k; m.y += (ly - m.y) * k;
        continue;
      }
      const drag = m.ground ? 4 : 1.4;
      m.vx *= 1 - drag * dt; m.vy *= 1 - drag * dt;
      if (!m.ground) m.vy -= 40 * dt;
      m.x += m.vx * dt + (m.ground ? 0 : Math.sin(m.age * 4 + m.seed) * 20 * dt);
      m.y = Math.max(0, m.y + m.vy * dt);
    }
    for (const o of s.orbs) {
      o.age += dt; o.x += o.vx * dt; o.y += o.vy * dt;
      if (Math.random() < dt * 50) spawn(s, o.x, o.y, rand([-80, 80]), rand([-80, 80]), { life: 0.5, rgb: pick([LIGHT_RGB, '255,240,210']) });
      if (o.age >= ORB_LIFE_S) { s.bursts.push({ x: o.x, y: o.y, age: 0, scale: 1.2 }); stars(s, o.x, o.y, 8, 120); }
    }
    s.orbs = s.orbs.filter((o) => o.age < ORB_LIFE_S);
    for (const b of s.bursts) b.age += dt;
    s.bursts = s.bursts.filter((b) => b.age < Math.max(BURST_S, RING_S));
    for (const k of s.stars) { k.age += dt; k.y += k.vy * dt; }
    s.stars = s.stars.filter((k) => k.age < k.life);
    s.trail.push(lx, ly, ctx.time);
    while (s.trail.length > 6 && ctx.time - s.trail[2] > TRAIL_S) s.trail.splice(0, 3);
    const charge = s.charging ? 1 : 0, rate = charge > s.charge ? 1 / CHARGE_IN_S : 1 / CHARGE_OUT_S;
    s.charge += Math.sign(charge - s.charge) * Math.min(Math.abs(charge - s.charge), rate * dt);
    s.fade += Math.sign((s.faded ? 1 : 0) - s.fade) * Math.min(Math.abs((s.faded ? 1 : 0) - s.fade), dt / FADE_S);
    s.flash = Math.max(0, s.flash - dt);
  },

  afterApply(ctx) {
    const s = fx(ctx), k = s.flash / FLASH_S, rgb = [0, 1, 2].map((i) => 1 + (DEAD_RGB[i] - 1) * s.fade);
    for (const n of TINT_SLOTS) {
      ctx.skeleton.findSlot(n)?.pose.color.set(rgb[0] + (FLASH_RGB[0] - rgb[0]) * k, rgb[1] + (FLASH_RGB[1] - rgb[1]) * k,
        rgb[2] + (FLASH_RGB[2] - rgb[2]) * k, 1);
    }
  },

  draw(ctx, d: WorldDraw) {
    const s = fx(ctx), [lx, ly] = at(ctx, 'lantern'), [hx, hy] = at(ctx, 'hip');
    const near = Math.max(0, 1 - Math.max(0, hy - 200) / SHADOW_FAR);
    d.image(s.shadow, hx, 0, [SHADOW_W / 2, SHADOW_H / 2], 0.6 + 0.4 * near, 0, 0.5 + 0.5 * near);

    const light = 1 - s.fade, pulse = 0.5 + 0.5 * Math.sin((ctx.time * Math.PI * 2) / LIGHT_PERIOD_S);
    d.glow(lx, ly, (150 + 40 * pulse + 220 * s.charge) * light, LIGHT_RGB, (0.35 + 0.15 * pulse + 0.4 * s.charge) * light);
    if (s.glow && light > 0) {
      const img = s.glow.image;
      d.image(img, lx, ly, [img.width / 2, img.height / 2], GLOW_SCALE * (1 + 0.1 * pulse + 1.6 * s.charge),
        ctx.time * (40 + 400 * s.charge), (0.55 + 0.25 * pulse + 0.2 * s.charge) * light, true);
    }
    for (let i = 0; i < FIREFLIES && light > 0; i++) {
      const t = ctx.time * (0.7 + i * 0.13) + i * 2.1;
      const x = lx + Math.cos(t) * FIREFLY_R * (1 + 0.3 * Math.sin(t * 1.7)), y = ly + Math.sin(t * 1.3) * FIREFLY_R * 0.8;
      d.glow(x, y, 14, '255,240,180', 0.7 * light * (0.6 + 0.4 * Math.sin(t * 5)));
    }

    const tr = s.trail;
    for (let i = 3; i < tr.length; i += 3) {
      const sp = Math.hypot(tr[i] - tr[i - 3], tr[i + 1] - tr[i - 2]) / Math.max(1e-3, tr[i + 2] - tr[i - 1]);
      const a = Math.min(1, sp / TRAIL_SPEED) * Math.max(0, 1 - (ctx.time - tr[i + 2]) / TRAIL_S) * light;
      if (a < 0.02) continue;
      d.line(tr[i - 3], tr[i - 2], tr[i], tr[i + 1], `rgba(${LIGHT_RGB},${0.45 * a})`, 30 * a);
      d.line(tr[i - 3], tr[i - 2], tr[i], tr[i + 1], `rgba(255,255,255,${0.85 * a})`, 9 * a);
    }

    for (let i = 0; i < s.live; i++) {
      const m = s.motes[i], t = m.age / m.life;
      const a = Math.min(1, t * 6, (1 - t) * 2.5) * (m.ground ? 0.5 : 0.7 + 0.3 * Math.sin(m.age * 16 + m.seed));
      d.glow(m.x, m.y, m.size * 3, m.rgb, 0.35 * a);
      if (!m.ground) d.glow(m.x, m.y, m.size, '255,255,255', 0.8 * a);
    }

    for (const o of s.orbs) {
      d.glow(o.x, o.y, 130, LIGHT_RGB, 0.6);
      if (s.glow) d.image(s.glow.image, o.x, o.y, [s.glow.image.width / 2, s.glow.image.height / 2], 0.42, o.age * 900, 1, true);
    }
    for (const b of s.bursts) {
      const t = b.age / BURST_S, r = b.age / RING_S;
      if (t < 1 && s.sparkles) {
        const img = s.sparkles.image, grow = 1 - (1 - Math.min(1, t * 3)) ** 3;
        d.image(img, b.x, b.y, [img.width / 2, img.height / 2], b.scale * (0.3 + 0.9 * grow), t * 40, 1 - t * t, true);
        d.glow(b.x, b.y, 200 * b.scale * grow, '255,255,255', 0.6 * (1 - t));
      }
      if (r < 1) {
        const rad = 40 + 260 * b.scale * (1 - (1 - r) ** 2), pts: number[] = [];
        for (let k = 0; k <= 32; k++) pts.push(b.x + Math.cos((k / 32) * Math.PI * 2) * rad, b.y + Math.sin((k / 32) * Math.PI * 2) * rad);
        d.path(pts, `rgba(${LIGHT_RGB},${0.8 * (1 - r)})`, 6 * (1 - r));
      }
    }
    for (const k of s.stars) {
      const t = k.age / k.life, a = Math.sin(t * Math.PI), r = k.size * (0.6 + 0.8 * a);
      d.glow(k.x, k.y, r * 2.4, '255,214,120', 0.35 * a);
      d.line(k.x - r, k.y, k.x + r, k.y, `rgba(255,250,220,${0.9 * a})`, 2);
      d.line(k.x, k.y - r, k.x, k.y + r, `rgba(255,250,220,${0.9 * a})`, 2);
    }
  },
};
