import type { Bone } from '../../../engine/core/Bone';
import type { TrackEntry } from '../../../engine/core/animation/TrackEntry';
import type { WorldDraw } from '../view/world-draw';
import { every, fxImage, type FxImage } from './helpers';
import type { ExampleCtx, ExampleFx } from './types';
import { ARC_S, BOLT_S, CYAN, GOLD, WHITE, drawArc, drawBolt, makeArc, makeBolt, stepBolt, type Arc,
  type Bolt } from './zephyr-storm';

const VIOLET = '150,130,255';
const SPINE = ['seg_1', 'seg_2', 'seg_3', 'seg_4', 'seg_5', 'seg_6', 'seg_7', 'seg_8', 'seg_9'];
const TINT_SLOTS = ['body', 'whisker_b', 'horn', 'jaw', 'head', 'eyes', 'whisker_f'];
/** Tail wisps per second and their drift, per animation (in-place cycles fake forward speed). */
const WISPS: Record<string, { rate: number; wind: number }> = {
  idle: { rate: 1.5, wind: -40 }, fly: { rate: 6, wind: -520 }, loop: { rate: 6, wind: -120 }, bite: { rate: 3, wind: -80 },
};
const WISP_S: [number, number] = [0.7, 1.2], WISP_SCALE: [number, number] = [0.32, 0.5];
const STREAK_RATE = 22, STREAK_SPEED = 2100;
/** Animations where the body follows its own path, so the spine leaves speed ghosts. */
const GHOSTS = ['loop', 'fly'];
const GHOST_S = 0.16, GHOST_SPEED = 900, SNOUT_TRAIL_S = 0.14, SNOUT_SPEED = 1400;
const HITSTOP_S = 0.07, HITSTOP_SCALE = 0.05;
const BITE_S = 0.28;
const CHARGE_IN_S = 0.6, CHARGE_OUT_S = 0.2, ARC_RATE = 30, SUCK_RATE = 50, SUCK_R = 320;
const CRACKLE_PERIOD_S = 2.8, RING_S = 0.6, FLASH_S = 0.25, FLASH_RGB = [1, 0.5, 0.65];
const FADE_S = 1.6, DEAD_RGB = [0.5, 0.56, 0.78], DISSOLVE_RATE = 10;
const SHADOW_W = 520, SHADOW_H = 70, SHADOW_FAR = 600;

interface Particle { x: number; y: number; vx: number; vy: number; age: number; life: number; size: number; rgb: string;
  spin: number; home: boolean }
interface Ring { x: number; y: number; age: number; scale: number; rgb: string }
interface Ghost { pts: number[]; t: number; a: number }

interface FxState {
  wisps: Particle[];
  sparks: Particle[];
  motes: Particle[];
  rings: Ring[];
  arcs: Arc[];
  bolts: Bolt[];
  bites: Ring[];
  ghosts: Ghost[];
  snout: number[];
  wispDebt: number;
  dissolveDebt: number;
  streakDebt: number;
  arcDebt: number;
  suckDebt: number;
  charge: number;
  charging: boolean;
  flash: number;
  fade: number;
  faded: boolean;
  stop: { entry: TrackEntry; left: number } | null;
  cloud: FxImage | null;
  bolt: FxImage | null;
  shadow: HTMLCanvasElement;
}

const rand = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);
const fx = (ctx: ExampleCtx) => ctx.vars.fx as FxState;
const anim = (ctx: ExampleCtx) => ctx.state.getTrack(0)?.animation?.name ?? 'idle';
const bone = (ctx: ExampleCtx, name: string) => ctx.skeleton.findBone(name)!;
const at = (ctx: ExampleCtx, name: string): [number, number] => {
  const p = bone(ctx, name).appliedPose;
  return [p.worldX, p.worldY];
};
const along = (b: Bone, k: number): [number, number] => {
  const p = b.appliedPose;
  return [p.worldX + p.a * b.data.length * k, p.worldY + p.c * b.data.length * k];
};
/** Between the snout and the jaw tip: where breath and bites come from. */
function mouth(ctx: ExampleCtx): [number, number] {
  const [hx, hy] = along(bone(ctx, 'head'), 0.95), [jx, jy] = along(bone(ctx, 'jaw'), 0.85);
  return [(hx + jx) / 2, (hy + jy) / 2];
}
const headDir = (ctx: ExampleCtx) => (bone(ctx, 'head').appliedPose.getWorldRotationX() * Math.PI) / 180;
const tailTip = (ctx: ExampleCtx) => along(bone(ctx, 'seg_9'), 1);

function spine(ctx: ExampleCtx): number[] {
  const pts: number[] = [];
  for (const n of SPINE) pts.push(...at(ctx, n));
  pts.push(...tailTip(ctx));
  return pts;
}

function sparks(s: FxState, x: number, y: number, n: number, rgb: string, dir = 0, spread = Math.PI, speed = 1) {
  for (let i = 0; i < n; i++) {
    const a = dir + (Math.random() * 2 - 1) * spread, v = rand([500, 1400]) * speed;
    s.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 0, life: rand([0.15, 0.4]), size: rand([2.5, 5]),
      rgb, spin: 0, home: false });
  }
}

function wisp(s: FxState, x: number, y: number, vx: number, vy: number, scale = 1) {
  s.wisps.push({ x, y, vx, vy, age: 0, life: rand(WISP_S), size: rand(WISP_SCALE) * scale, rgb: '', spin: rand([-40, 40]),
    home: false });
}

function burst(s: FxState, x: number, y: number, n: number, speed: number, scale = 1) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, v = rand([0.3, 1]) * speed;
    wisp(s, x, y, Math.cos(a) * v, Math.sin(a) * v * 0.6, scale);
  }
}

/** A short crackling arc between two points. */
function arc(s: FxState, x0: number, y0: number, x1: number, y1: number, rgb = CYAN, width = 3) {
  s.arcs.push(makeArc(x0, y0, x1, y1, rgb, width));
}

function hitstop(ctx: ExampleCtx, s: FxState) {
  const e = ctx.state.getTrack(0);
  if (!e) return;
  if (s.stop) s.stop.entry.timeScale = 1;
  e.timeScale = HITSTOP_SCALE;
  s.stop = { entry: e, left: HITSTOP_S };
}

function onEvent(ctx: ExampleCtx, name: string) {
  const s = fx(ctx), [mx, my] = mouth(ctx), [hx, hy] = at(ctx, 'hip');
  if (name === 'dash' || name === 'whoosh') burst(s, hx - 80, hy - 120, 8, 420); else if (name === 'bite') {
    s.bites.push({ x: mx, y: my, age: 0, scale: 1, rgb: WHITE });
    sparks(s, mx, my, 18, Math.random() < 0.5 ? GOLD : CYAN, headDir(ctx), 1.1);
    hitstop(ctx, s);
  } else if (name === 'gather') s.charging = true;
  else if (name === 'thunder') {
    s.charging = false;
    const b = makeBolt(mx, my, headDir(ctx));
    s.bolts.push(b);
    s.rings.push({ x: mx, y: my, age: 0, scale: 1.3, rgb: GOLD });
    sparks(s, mx, my, 24, GOLD, b.dir, 0.6, 1.4);
    hitstop(ctx, s);
  } else if (name === 'apex') {
    sparks(s, mx, my, 10, WHITE, 0, Math.PI, 0.6);
    s.rings.push({ x: hx, y: hy, age: 0, scale: 1.6, rgb: CYAN });
  } else if (name === 'hurt') {
    s.flash = FLASH_S;
    sparks(s, mx - 60, my - 40, 16, GOLD);
    burst(s, hx - 120, hy - 120, 8, 360);
  } else if (name === 'land') {
    const pts = spine(ctx);
    for (let i = 0; i < pts.length; i += 4) burst(s, pts[i], 20, 2, 380, 1.3);
  } else if (name === 'fade') s.faded = true;
  else if (name === 'roar') {
    for (let i = 0; i < 3; i++) s.rings.push({ x: mx, y: my, age: -i * 0.12, scale: 1.4 + i * 0.4, rgb: i ? CYAN : GOLD });
    const [tx, ty] = along(bone(ctx, 'horn'), 1);
    sparks(s, tx, ty, 14, GOLD, Math.PI / 2, 1);
  }
}

function makeShadow(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = SHADOW_W; c.height = SHADOW_H;
  const g = c.getContext('2d')!;
  g.scale(1, SHADOW_H / SHADOW_W);
  const grad = g.createRadialGradient(SHADOW_W / 2, SHADOW_W / 2, 0, SHADOW_W / 2, SHADOW_W / 2, SHADOW_W / 2);
  grad.addColorStop(0, 'rgba(6,10,30,0.5)');
  grad.addColorStop(1, 'rgba(6,10,30,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, SHADOW_W, SHADOW_W);
  return c;
}

const age = <T extends { age: number }>(list: T[], dt: number, life: (t: T) => number) => {
  for (const t of list) t.age += dt;
  return list.filter((t) => t.age < life(t));
};

function move(list: Particle[], dt: number, drag: number, lift: number) {
  for (const p of list) {
    p.vx *= 1 - drag * dt; p.vy = p.vy * (1 - drag * dt) + lift * dt;
    p.x += p.vx * dt; p.y += p.vy * dt;
  }
}

/** Zephyr's effects, drawn by the example on top of the skeleton: storm breath, charge arcs, bite flashes with
 * hitstop, speed ghosts, cloud wisps, shockwaves and the dissolve. The skeleton holds motion and events only. */
export const zephyrFx: ExampleFx = {
  setup(ctx) {
    const s: FxState = {
      wisps: [], sparks: [], motes: [], rings: [], arcs: [], bolts: [], bites: [], ghosts: [], snout: [],
      wispDebt: 0, dissolveDebt: 0, streakDebt: 0, arcDebt: 0, suckDebt: 0, charge: 0, charging: false, flash: 0,
      fade: 0, faded: false,
      stop: null, cloud: null, bolt: null, shadow: makeShadow(),
    };
    ctx.vars.fx = s;
    fxImage('zephyr', 'cloud_puff.png').then((img) => { s.cloud = img; });
    fxImage('zephyr', 'lightning.png').then((img) => { s.bolt = img; });
    ctx.state.addListener({ event: (_e, ev) => onEvent(ctx, ev.data.name) });
  },

  update(ctx, dt) {
    const s = fx(ctx), name = anim(ctx), [mx, my] = mouth(ctx);
    if (s.stop && (s.stop.left -= dt) <= 0) { s.stop.entry.timeScale = 1; s.stop = null; }
    if (name !== 'death') s.faded = false;
    if (name !== 'thunder') s.charging = false;

    const w = WISPS[name], [tx, ty] = tailTip(ctx);
    for (s.wispDebt += (w?.rate ?? 0) * (1 - s.fade) * dt; s.wispDebt >= 1; s.wispDebt--) {
      wisp(s, tx + rand([-30, 30]), ty + rand([-30, 30]), (w?.wind ?? 0) * rand([0.6, 1.2]), rand([10, 60]));
    }
    if (name === 'fly') {
      const [hx, hy] = at(ctx, 'hip');
      for (s.streakDebt += STREAK_RATE * dt; s.streakDebt >= 1; s.streakDebt--) {
        s.sparks.push({ x: hx + rand([-900, 300]), y: hy + rand([-420, 260]), vx: -STREAK_SPEED * rand([0.7, 1.2]), vy: 0,
          age: 0, life: 0.25, size: 2, rgb: Math.random() < 0.5 ? CYAN : WHITE, spin: 0, home: false });
      }
    }
    if (s.faded) {
      const pts = spine(ctx);
      for (s.dissolveDebt += DISSOLVE_RATE * dt; s.dissolveDebt >= 1; s.dissolveDebt--) {
        const k = 2 * Math.floor(Math.random() * (pts.length / 2));
        wisp(s, pts[k] + rand([-40, 40]), pts[k + 1] + rand([-10, 30]), rand([-30, 30]), rand([60, 140]), 0.8);
      }
    }

    if (s.charging) {
      const pts = spine(ctx);
      for (s.arcDebt += ARC_RATE * dt; s.arcDebt >= 1; s.arcDebt--) {
        const k = 2 * Math.floor(Math.random() * (pts.length / 2 - 1));
        const rgb = Math.random() < 0.3 ? GOLD : CYAN;
        arc(s, pts[k], pts[k + 1], pts[k + 2] + rand([-50, 50]), pts[k + 3] + rand([-50, 50]), rgb, 2.5);
      }
      for (s.suckDebt += SUCK_RATE * dt; s.suckDebt >= 1; s.suckDebt--) {
        const a = Math.random() * Math.PI * 2;
        s.motes.push({ x: mx + Math.cos(a) * SUCK_R, y: my + Math.sin(a) * SUCK_R, vx: 0, vy: 0, age: 0, life: 0.45,
          size: rand([2, 4]), rgb: Math.random() < 0.5 ? CYAN : WHITE, spin: 0, home: true });
      }
    }
    for (const m of s.motes) {
      m.age += dt;
      const k = Math.min(1, dt * 7 + (m.age / m.life) ** 2 * 0.3);
      m.x += (mx - m.x) * k; m.y += (my - m.y) * k;
    }
    s.motes = s.motes.filter((m) => m.age < m.life);
    if (name !== 'death') {
      every(ctx, 'crackle', CRACKLE_PERIOD_S, () => {
        const [ax, ay] = along(bone(ctx, 'horn'), 0.3), [bx, by] = along(bone(ctx, 'horn'), 1);
        arc(s, ax, ay, bx + rand([-30, 30]), by + rand([-30, 30]), GOLD, 2);
      });
    }

    for (const b of s.bolts) stepBolt(b, dt);
    move(s.sparks, dt, 3, -500);
    move(s.wisps, dt, 1.2, 30);
    for (const p of s.wisps) p.spin *= 1 - dt;
    s.sparks = age(s.sparks, dt, (p) => p.life);
    s.wisps = age(s.wisps, dt, (p) => p.life);
    s.rings = age(s.rings, dt, () => RING_S);
    s.arcs = age(s.arcs, dt, () => ARC_S);
    s.bolts = s.bolts.filter((b) => b.age < BOLT_S);
    s.bites = age(s.bites, dt, () => BITE_S);

    const target = s.charging ? 1 : 0, rate = target > s.charge ? 1 / CHARGE_IN_S : 1 / CHARGE_OUT_S;
    s.charge += Math.sign(target - s.charge) * Math.min(Math.abs(target - s.charge), rate * dt);
    const f = s.faded ? 1 : 0;
    s.fade += Math.sign(f - s.fade) * Math.min(Math.abs(f - s.fade), dt / FADE_S);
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
    const s = fx(ctx), [hx, hy] = at(ctx, 'hip'), [mx, my] = mouth(ctx);
    const near = Math.max(0, 1 - Math.max(0, hy - 120) / SHADOW_FAR);
    d.image(s.shadow, hx - 260, 0, [SHADOW_W / 2, SHADOW_H / 2], 0.7 + 0.5 * near, 0, 0.35 + 0.65 * near);

    // Speed ghosts: the spine of recent fast frames, fading behind the body.
    const pts = spine(ctx), last = s.ghosts[s.ghosts.length - 1];
    const speed = last ? Math.hypot(pts[0] - last.pts[0], pts[1] - last.pts[1]) / Math.max(1e-3, ctx.time - last.t) : 0;
    s.ghosts.push({ pts, t: ctx.time, a: GHOSTS.includes(anim(ctx)) ? Math.min(1, speed / GHOST_SPEED) : 0 });
    while (s.ghosts.length > 2 && ctx.time - s.ghosts[0].t > GHOST_S) s.ghosts.shift();
    for (const g of s.ghosts.slice(0, -1)) {
      const a = g.a * (1 - (ctx.time - g.t) / GHOST_S);
      if (a < 0.04) continue;
      d.path(g.pts, `rgba(${CYAN},${0.22 * a})`, 30 * a);
      d.path(g.pts, `rgba(${WHITE},${0.3 * a})`, 5 * a);
    }

    // Snout trail: a bright streak behind the head on fast moves.
    s.snout.push(mx, my, ctx.time);
    while (s.snout.length > 6 && ctx.time - s.snout[2] > SNOUT_TRAIL_S) s.snout.splice(0, 3);
    const tr = s.snout;
    for (let i = 3; i < tr.length; i += 3) {
      const sp = Math.hypot(tr[i] - tr[i - 3], tr[i + 1] - tr[i - 2]) / Math.max(1e-3, tr[i + 2] - tr[i - 1]);
      const a = Math.min(1, sp / SNOUT_SPEED) * Math.max(0, 1 - (ctx.time - tr[i + 2]) / SNOUT_TRAIL_S);
      if (a < 0.03) continue;
      d.line(tr[i - 3], tr[i - 2], tr[i], tr[i + 1], `rgba(${CYAN},${0.4 * a})`, 34 * a);
      d.line(tr[i - 3], tr[i - 2], tr[i], tr[i + 1], `rgba(${WHITE},${0.85 * a})`, 8 * a);
    }

    if (s.cloud) {
      const img = s.cloud.image;
      for (const p of s.wisps) {
        const t = p.age / p.life, a = Math.min(1, t * 5) * (1 - t);
        d.image(img, p.x, p.y, [img.width / 2, img.height / 2], p.size * (0.6 + 0.8 * t), p.spin * p.age, 0.6 * a);
      }
    }

    for (const b of s.bolts) drawBolt(d, b, s.bolt?.image ?? null);

    for (const r of s.rings) {
      if (r.age < 0) continue;
      const t = r.age / RING_S, rad = 40 + 300 * r.scale * (1 - (1 - t) ** 3), ring: number[] = [];
      for (let k = 0; k <= 36; k++) {
        const u = (k / 36) * Math.PI * 2;
        ring.push(r.x + Math.cos(u) * rad, r.y + Math.sin(u) * rad * 0.8);
      }
      d.path(ring, `rgba(${r.rgb},${0.75 * (1 - t)})`, 8 * (1 - t) + 1);
    }

    for (const b of s.bites) {
      const t = b.age / BITE_S, close = Math.min(1, t * 4), r = 110 * (1 + 0.4 * t), dir = headDir(ctx), a = 1 - t;
      d.glow(b.x, b.y, 200 * (1 - t), WHITE, 0.7 * a);
      for (const side of [1, -1]) {
        const fang: number[] = [];
        for (let k = 0; k <= 12; k++) {
          const u = (k / 12 - 0.5) * Math.PI * 0.9, off = side * (1 - close) * 60;
          fang.push(b.x + Math.cos(dir + u) * r * 0.5 + Math.cos(dir + Math.PI / 2) * (off + side * Math.cos(u) * r * 0.4),
            b.y + Math.sin(dir + u) * r * 0.5 + Math.sin(dir + Math.PI / 2) * (off + side * Math.cos(u) * r * 0.4));
        }
        d.path(fang, `rgba(${GOLD},${0.9 * a})`, 7 * a + 1);
      }
    }

    for (const c of s.arcs) drawArc(d, c);

    for (const m of s.motes) {
      const t = m.age / m.life;
      d.glow(m.x, m.y, m.size * 4, m.rgb, 0.6 * t);
    }
    for (const p of s.sparks) {
      const a = 1 - p.age / p.life;
      d.line(p.x, p.y, p.x - p.vx * 0.03, p.y - p.vy * 0.03, `rgba(${p.rgb},${a})`, p.size);
    }

    const [ex, ey] = at(ctx, 'eyes'), pulse = 0.5 + 0.5 * Math.sin(ctx.time * 30);
    if (s.charge > 0.01) {
      d.glow(mx, my, (80 + 180 * s.charge) * (0.85 + 0.15 * pulse), GOLD, 0.55 * s.charge);
      d.glow(mx, my, 50 * s.charge, WHITE, 0.9 * s.charge);
      d.glow(ex, ey, 90 * s.charge, CYAN, 0.5 * s.charge);
    }
    d.glow(ex, ey, 60, VIOLET, 0.12 * (1 - s.fade));
  },
};
