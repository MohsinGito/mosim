import type { WorldDraw } from '../view/world-draw';

export const CYAN = '110,235,255', GOLD = '255,214,90', WHITE = '255,255,255';
export const BOLT_S = 0.55, ARC_S = 0.12;
const BOLT_LEN = 1500, BOLT_REGEN_S = 0.045, BRANCHES = 3;

/** A breath bolt: re-jagged every few frames so it flickers. */
export interface Bolt { x: number; y: number; dir: number; age: number; regen: number; main: number[]; branches: number[][] }
/** A short crackle between two points. */
export interface Arc { pts: number[]; age: number; rgb: string; width: number }

const rand = (r: [number, number]) => r[0] + Math.random() * (r[1] - r[0]);

/** A jagged line: midpoint displacement, `rough` = sideways jitter as a fraction of each piece. */
function jag(x0: number, y0: number, x1: number, y1: number, rough: number, depth: number): number[] {
  if (depth === 0) return [x0, y0, x1, y1];
  const len = Math.hypot(x1 - x0, y1 - y0), off = (Math.random() * 2 - 1) * rough * len;
  const mx = (x0 + x1) / 2 - ((y1 - y0) / len) * off, my = (y0 + y1) / 2 + ((x1 - x0) / len) * off;
  return [...jag(x0, y0, mx, my, rough, depth - 1).slice(0, -2), ...jag(mx, my, x1, y1, rough, depth - 1)];
}

function regen(b: Bolt) {
  const ex = b.x + Math.cos(b.dir) * BOLT_LEN, ey = b.y + Math.sin(b.dir) * BOLT_LEN;
  b.main = jag(b.x, b.y, ex, ey, 0.22, 6);
  b.branches = [];
  for (let i = 0; i < BRANCHES; i++) {
    const k = 2 * Math.floor(rand([0.2, 0.75]) * (b.main.length / 2)), a = b.dir + rand([-0.9, 0.9]);
    const len = rand([200, 420]), x = b.main[k], y = b.main[k + 1];
    b.branches.push(jag(x, y, x + Math.cos(a) * len, y + Math.sin(a) * len, 0.3, 4));
  }
  b.regen = BOLT_REGEN_S;
}

/** `dir` in radians. */
export function makeBolt(x: number, y: number, dir: number): Bolt {
  const b: Bolt = { x, y, dir, age: 0, regen: 0, main: [], branches: [] };
  regen(b);
  return b;
}

export function stepBolt(b: Bolt, dt: number) {
  b.age += dt;
  if ((b.regen -= dt) <= 0) regen(b);
}

export const makeArc = (x0: number, y0: number, x1: number, y1: number, rgb: string, width: number): Arc =>
  ({ pts: jag(x0, y0, x1, y1, 0.25, 4), age: 0, rgb, width });

/** The bolt with its glow and branches; `spark` (the bolt sprite) pops at the far end. */
export function drawBolt(d: WorldDraw, b: Bolt, spark: HTMLCanvasElement | null) {
  const t = b.age / BOLT_S, a = (1 - t * t) * (0.7 + 0.3 * Math.random());
  d.glow(b.x, b.y, 260 * (1 - t), GOLD, 0.6 * a);
  d.path(b.main, `rgba(${CYAN},${0.35 * a})`, 34 * a);
  d.path(b.main, `rgba(${GOLD},${0.9 * a})`, 10 * a);
  d.path(b.main, `rgba(${WHITE},${a})`, 3.5);
  for (const br of b.branches) {
    d.path(br, `rgba(${CYAN},${0.45 * a})`, 10 * a);
    d.path(br, `rgba(${WHITE},${0.9 * a})`, 2);
  }
  const ex = b.main[b.main.length - 2], ey = b.main[b.main.length - 1];
  d.glow(ex, ey, 300 * a, WHITE, 0.4 * a);
  if (spark && t < 0.6) {
    const rot = (b.dir * 180) / Math.PI + t * 90;
    d.image(spark, ex, ey, [spark.width / 2, spark.height / 2], 0.9 * (1 + t), rot, 1 - t / 0.6);
  }
}

export function drawArc(d: WorldDraw, c: Arc) {
  const a = 1 - c.age / ARC_S;
  d.path(c.pts, `rgba(${c.rgb},${0.5 * a})`, c.width * 3);
  d.path(c.pts, `rgba(${WHITE},${a})`, c.width * 0.6);
}
