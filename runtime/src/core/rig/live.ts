/**
 * A shipped rig playing in a game (doc 19, A5): the rig, its player and its beats, shared by the
 * Phaser and Three adapters. Each frame `update(dt)` advances the moves, steps the dangles and
 * returns what to draw (rig space: pixels, y up, (0, 0) at the feet).
 */

import type { Region } from "./atlas";
import { type DrawCommand, drawList } from "./draw";
import { applyEffect, type Effect, effectOf } from "./effects";
import { boxesAt, boxesCrossed, boxesOverlap, hitBoxes, pointAt } from "./hit";
import { type PlayerEvent, type PlayOptions, RigPlayer } from "./player";
import { Rig } from "./pose";
import { loadShippedRig, type ShippedMove, type ShippedRig } from "./shipped";

/** What a move's beat asks for when it plays. */
export interface BeatEvent {
  kind: "moment" | "signal" | "sound" | "fx" | "flash" | "camera";
  value: string;
  /** The move it came from. */
  move: string;
  /** Seconds into the move. */
  t: number;
  /** Sound beats: loudness 0..1 and left/right -1..1, when the beat sets them. */
  volume?: number;
  balance?: number;
}

/** A rig carried by another (a rider, a weapon in a hand). */
interface Attached {
  rig: LiveRig;
  joint: number;
  /** Drawn right after this piece (else on top). */
  after: number;
}

const BEAT_KINDS = new Set<BeatEvent["kind"]>([
  "moment",
  "signal",
  "sound",
  "fx",
  "flash",
  "camera",
]);

const loaded = new WeakMap<object, ReturnType<typeof loadShippedRig>>();

/** Parses a shipped rig once per file object (every sprite of a character shares it). */
function load(file: ShippedRig): ReturnType<typeof loadShippedRig> {
  let hit = loaded.get(file);
  if (!hit) {
    hit = loadShippedRig(file);
    loaded.set(file, hit);
  }
  return hit;
}

export type LivePlayOptions = PlayOptions;

export class LiveRig {
  readonly rig: Rig;
  readonly player: RigPlayer;
  readonly file: ShippedRig;
  private readonly regions: Map<string, Region>;
  private readonly moves: Record<string, ShippedMove>;
  private beatListeners: ((e: BeatEvent) => void)[] = [];
  /** Handles pointed at a world point: reach index → point and mix. */
  private aims = new Map<number, { x: number; y: number; mix: number }>();
  private attached: Attached[] = [];
  /** Draw-time effect (shaking, swirling), and seconds it has left (Infinity: until cleared). */
  effect: Effect | null = null;
  private effectLeft = Number.POSITIVE_INFINITY;

  constructor(file: ShippedRig) {
    this.file = file;
    const { data, regions, moves } = load(file);
    this.rig = new Rig(data);
    this.player = new RigPlayer(this.rig);
    this.regions = regions;
    this.moves = moves;
    for (const m of file.mixes ?? []) this.player.setMix(m.from, m.to, m.duration);
    this.player.onEvent((e: PlayerEvent) => {
      if (!BEAT_KINDS.has(e.name as BeatEvent["kind"])) return;
      const beat: BeatEvent = {
        kind: e.name as BeatEvent["kind"],
        value: e.string ?? "",
        move: e.clip,
        t: e.t,
        ...(e.volume !== undefined ? { volume: e.volume } : {}),
        ...(e.balance !== undefined ? { balance: e.balance } : {}),
      };
      // `fx` beats can start a draw effect: `jitter 3 3 0.4` (x, y, seconds), `swirl 180 120`, `none`.
      if (beat.kind === "fx") {
        const [head = "", ...rest] = beat.value.trim().split(/\s+/);
        const fx = effectOf(beat.value);
        if (fx !== undefined) {
          const secs =
            head === "jitter" ? Number(rest[2]) : head === "swirl" ? Number(rest[4]) : NaN;
          this.setEffect(fx, Number.isFinite(secs) ? secs : undefined);
        }
      }
      for (const l of this.beatListeners) l(beat);
    });
    this.rig.update(0, "off");
  }

  /** Move names, in file order. */
  get moveNames(): string[] {
    return Object.keys(this.moves);
  }

  /** Ground to the top of the body, art pixels. */
  get height(): number {
    return this.file.height ?? 100;
  }

  has(name: string): boolean {
    return name in this.moves;
  }

  /**
   * Plays a move (loops default to the move's kind). Returns false when the rig has no such
   * move. Masks name joints (`["chest"]` plays an upper-body move over the legs).
   */
  play(name: string, options: LivePlayOptions = {}): boolean {
    const m = this.moves[name];
    if (!m) return false;
    // Additive moves (breathing, flinch) layer on track 1 by default, over whatever plays.
    const track = options.track ?? (m.additive ? 1 : 0);
    if (m.dangleWeight !== undefined && track === 0) this.rig.dangleWeight = m.dangleWeight;
    return this.player.play(name, {
      loop: m.kind === "loop",
      ...(m.additive ? { additive: true } : {}),
      ...options,
      track,
    });
  }

  /** Plays `name` when the track's current move ends. */
  queue(name: string, options: LivePlayOptions = {}): void {
    const m = this.moves[name];
    if (!m) return;
    this.player.queue(name, {
      loop: m.kind === "loop",
      ...(m.additive ? { additive: true, track: 1 } : {}),
      ...options,
    });
  }

  /** Wears outfits on top of the base (later ones win). */
  wear(outfits: string[]): void {
    this.rig.wear(outfits);
  }

  onBeat(fn: (e: BeatEvent) => void): () => void {
    this.beatListeners.push(fn);
    return () => {
      this.beatListeners = this.beatListeners.filter((l) => l !== fn);
    };
  }

  /** Teleports: dangles start from the current pose instead of swinging there. */
  reset(): void {
    this.rig.resetDangles();
  }

  /**
   * Points a handle (a reach, by name) at a world point (rig space: pixels, y up, feet at 0, 0)
   * every frame until released: a gun at the mouse, a head at a target. `mix` 0..1 is how far
   * the handle wins over the move. False when the rig has no such handle.
   */
  aim(handle: string, x: number, y: number, mix = 1): boolean {
    const r = this.rig.reachIndex(handle);
    if (r < 0) return false;
    this.aims.set(r, { x, y, mix });
    return true;
  }

  /** Stops aiming a handle: the move poses it again. */
  release(handle?: string): void {
    if (handle === undefined) this.aims.clear();
    else this.aims.delete(this.rig.reachIndex(handle));
    this.rig.pins.clear();
  }

  /** Names of the hit boxes holding a point (rig space). */
  hitsAt(x: number, y: number): string[] {
    return boxesAt(hitBoxes(this.rig), x, y);
  }

  /** Names of the hit boxes a line crosses (a sword swing, a bullet's path). */
  hitsAlong(x1: number, y1: number, x2: number, y2: number): string[] {
    return boxesCrossed(hitBoxes(this.rig), x1, y1, x2, y2);
  }

  /**
   * Which of this rig's boxes touch which of another's. (dx, dy) is where the other rig stands
   * relative to this one (its position minus this one's, rig space).
   */
  overlaps(other: LiveRig, dx = 0, dy = 0): { mine: string; theirs: string }[] {
    return boxesOverlap(hitBoxes(this.rig), hitBoxes(other.rig), dx, dy);
  }

  /** Where a point (by piece or point name) is now, with its direction in degrees. */
  point(name: string): { x: number; y: number; rotate: number } | null {
    return pointAt(this.rig, name);
  }

  /** Starts a draw effect (null clears it), for `seconds` or until changed. */
  setEffect(effect: Effect | null, seconds?: number): void {
    this.effect = effect;
    this.effectLeft = seconds ?? Number.POSITIVE_INFINITY;
  }

  /**
   * Carries another rig on a joint (a rider on a mount, a weapon rig in a hand): it moves, turns
   * and scales with the joint and is drawn right after `afterPiece` (else on top). The carried
   * rig plays its own moves; update only the carrier. While carried, its joints, dangles, hit
   * boxes and points are in this rig's space, so its hair and cloth swing as the joint moves.
   */
  attach(rig: LiveRig, joint: string, afterPiece?: string): boolean {
    const j = this.rig.data.joints.findIndex((x) => x.name === joint);
    if (j < 0 || rig === this) return false;
    const after = afterPiece ? this.rig.data.pieces.findIndex((p) => p.name === afterPiece) : -1;
    this.detach(rig);
    this.attached.push({ rig, joint: j, after });
    rig.rig.carrier = this.rig.world.slice(j * 6, j * 6 + 6);
    rig.rig.update(0, "reset");
    return true;
  }

  /** Puts a carried rig down: it stands on its own again (dangles start from its pose). */
  detach(rig: LiveRig): void {
    const was = this.attached.length;
    this.attached = this.attached.filter((a) => a.rig !== rig);
    if (this.attached.length === was) return;
    rig.rig.carrier = null;
    rig.rig.update(0, "reset");
  }

  /** Advances `dt` seconds and returns this frame's draw list. */
  update(dt: number): DrawCommand[] {
    const player = this.player;
    player.advance(dt);
    player.apply();
    this.rig.pins.clear();
    for (const [r, aim] of this.aims) {
      const reach = this.rig.data.reaches[r];
      if (!reach) continue;
      this.rig.reachState[r * 3] = aim.mix;
      this.rig.pins.set(reach.target, [aim.x, aim.y]);
    }
    this.rig.update(dt);
    let list = drawList(this.rig, (img) => this.regions.get(img));
    if (this.attached.length) list = this.withAttached(list, dt);
    if (this.effect) {
      applyEffect(list, this.effect);
      this.effectLeft -= dt;
      if (this.effectLeft <= 0) this.setEffect(null);
    }
    return list;
  }

  /**
   * Splices carried rigs' draw lists in. Each carried rig stands in its joint's world matrix
   * (`Rig.carrier`), so its draw list is already in this rig's space.
   */
  private withAttached(list: DrawCommand[], dt: number): DrawCommand[] {
    const w = this.rig.world;
    const out = [...list];
    for (const a of [...this.attached].reverse()) {
      const o = a.joint * 6;
      const carrier = a.rig.rig.carrier ?? new Float64Array(6);
      carrier.set(w.subarray(o, o + 6));
      a.rig.rig.carrier = carrier;
      const sub = a.rig.update(dt);
      // After the carrier piece's draw (pieces that draw nothing put it on top).
      let at = out.length;
      if (a.after >= 0) {
        const i = out.findIndex((c) => c.kind === "draw" && c.piece === a.after);
        if (i >= 0) at = i + 1;
      }
      out.splice(at, 0, ...sub);
    }
    return out;
  }
}

/** A shipped rig from a content bundle value (or undefined when it isn't one). */
export function asShippedRig(v: unknown): ShippedRig | undefined {
  const o = v as Partial<ShippedRig> | undefined;
  if (!o || typeof o !== "object" || !Array.isArray(o.joints) || !o.atlas || !o.moves) return;
  return o as ShippedRig;
}
