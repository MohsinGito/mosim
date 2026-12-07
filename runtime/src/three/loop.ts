/**
 * The adapter's clock. Three has no scene clock, so the runtime keeps one: feel tweens, hitstop
 * and slowmo, particles and trails run on it, and Mosim's play/pause/step/timescale drive it.
 *
 * It ticks itself on `requestAnimationFrame` until the game calls `m.update(dt)`; from then on the
 * game's frame drives it. `update` returns the game-time delta (0 while paused or in hitstop,
 * smaller in slowmo), so a game that steps its own simulation with it gets the same feel.
 */
import type { Ease } from "./util";

export interface TweenSpec {
  /** Milliseconds. */
  duration: number;
  ease?: Ease;
  /** Called every tick with eased progress 0..1. */
  update?: (k: number) => void;
  done?: () => void;
  /** Runs on real time: unaffected by pause, hitstop and slowmo (screen flashes, delays). */
  real?: boolean;
}

interface Tween extends TweenSpec {
  elapsed: number;
  cancelled: boolean;
}

export type TickListener = (dt: number, raw: number) => void;

const STEP = 1 / 60;
const MAX_DT = 0.1;

export class Loop {
  paused = false;
  /** Timescale set by Mosim or the game (1 = normal). */
  scale = 1;
  /** Game time in seconds. */
  time = 0;
  /** Who ticks the clock: itself on rAF, the game's `update`, or a Mosim stage. */
  driver: "auto" | "game" | "stage" = "auto";
  onPause: ((paused: boolean) => void) | undefined;
  /** Called on each `step` while paused (Mosim's link steps the game's own frame with it). */
  onStep: (() => void) | undefined;
  /** How the self-driven loop asks for its next frame (Mosim's link keeps its own running while it holds the game's). */
  raf: (cb: FrameRequestCallback) => number = (cb) => requestAnimationFrame(cb);
  private tweens: Tween[] = [];
  private slows: { scale: number; left: number }[] = [];
  private listeners = new Set<TickListener>();
  private steps = 0;
  private handle = 0;
  private last = 0;

  /** Starts the self-driven rAF loop (browser only). */
  start(): void {
    if (this.handle || typeof requestAnimationFrame === "undefined") return;
    const frame = (now: number) => {
      this.handle = this.raf(frame);
      const raw = this.last ? (now - this.last) / 1000 : 0;
      this.last = now;
      if (this.driver !== "game") this.tick(raw);
    };
    this.handle = this.raf(frame);
  }

  stop(): void {
    if (this.handle) cancelAnimationFrame(this.handle);
    this.handle = 0;
  }

  /** The scale game time runs at now: user scale × the strongest hitstop/slowmo. */
  get effectiveScale(): number {
    let s = this.scale;
    for (const slow of this.slows) s = Math.min(s, this.scale * slow.scale);
    return s;
  }

  /** Advances by `raw` real seconds; returns the game-time delta. */
  tick(raw: number): number {
    const r = Math.min(Math.max(raw, 0), MAX_DT);
    let dt = 0;
    if (!this.paused) dt = r * this.effectiveScale;
    else if (this.steps > 0) {
      this.steps--;
      dt = STEP * this.scale;
    }
    for (const s of this.slows) s.left -= r * 1000;
    this.slows = this.slows.filter((s) => s.left > 0);
    this.time += dt;
    const list = this.tweens;
    for (const t of list) {
      if (t.cancelled) continue;
      t.elapsed += (t.real ? r : dt) * 1000;
      const k = t.duration > 0 ? Math.min(1, t.elapsed / t.duration) : 1;
      t.update?.(t.ease ? t.ease(k) : k);
      if (k >= 1) {
        t.cancelled = true;
        t.done?.();
      }
    }
    this.tweens = this.tweens.filter((t) => !t.cancelled);
    for (const l of this.listeners) l(dt, r);
    return dt;
  }

  /** Runs a tween; returns a function that cancels it (without calling `done`). */
  tween(spec: TweenSpec): () => void {
    const t: Tween = { ...spec, elapsed: 0, cancelled: false };
    this.tweens.push(t);
    return () => {
      t.cancelled = true;
    };
  }

  /** Calls `fn` after `ms` (real time by default, like the Phaser player's timers). */
  after(ms: number, fn: () => void, real = true): () => void {
    return this.tween({ duration: ms, done: fn, real });
  }

  /** Slows game time to `scale` for `ms` of real time (hitstop ≈ 0, slowmo 0.3). */
  slow(scale: number, ms: number): void {
    this.slows.push({ scale: Math.max(0, scale), left: ms });
  }

  onTick(fn: TickListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  pause(): void {
    this.paused = true;
    this.onPause?.(true);
  }

  resume(): void {
    this.paused = false;
    this.steps = 0;
    this.onPause?.(false);
  }

  /** While paused, advances one 1/60 s frame on the next tick. */
  step(): void {
    if (!this.paused) return;
    this.steps++;
    this.onStep?.();
  }

  timescale(scale: number): void {
    this.scale = Math.max(0, scale);
  }

  /** Drops every running tween and slow (scene teardown). */
  clear(): void {
    for (const t of this.tweens) t.cancelled = true;
    this.tweens = [];
    this.slows = [];
  }
}
