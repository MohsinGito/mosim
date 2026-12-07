/**
 * Behaviors (doc 25 C3): a plain class attached to a Phaser object, with settings Mosim can edit
 * by hand. Phaser Editor's user component without the code generator:
 *
 * ```ts
 * export class Bob extends Behavior<Phaser.GameObjects.Image> {
 *   static settings = {
 *     height: { type: "number", default: 10, min: 0, max: 100, doc: "Bob height in px" },
 *     speed: { type: "number", default: 1, min: 0.1, max: 5 },
 *   };
 *   private baseY = 0;
 *   start() { this.baseY = this.target.y; }
 *   update(time: number) { this.target.y = this.baseY + Math.sin(time / 1000 * this.s.speed) * this.s.height; }
 * }
 * new Bob(dino, { height: 12 });
 * ```
 *
 * `awake` runs once the constructor is done, `start` before the first update, `update` every
 * scene update, `destroy` when the target or the scene goes. Every listener is removed then.
 * `this.s` is live: a hand edit to a setting that applies `now` changes it with no reload.
 * In dev with the live link on, each behavior notes the line that made it (`new Bob(…)`), so the
 * inspector shows its settings and edits their literals.
 */
import type Phaser from "phaser";
import type { Json } from "../core/json";
import type { Applies } from "../core/props";
import type { ObjectSite } from "./sites";
import { deepStack, recordSite } from "./sites";

/** One setting, in the property table's entry shape. Read by Mosim from the source. */
export interface SettingDef {
  type?: "number" | "string" | "boolean" | "color";
  default: Json;
  min?: number;
  max?: number;
  step?: number;
  applies?: Applies;
  doc?: string;
  /** The scenario that shows it (doc 18). */
  scenario?: string;
  /** Moments it fires. */
  moments?: string[];
}

export type SettingDefs = Record<string, SettingDef>;

// biome-ignore lint/suspicious/noExplicitAny: each behavior reads its own settings by name
type AnySettings = Record<string, any>;

/** A live behavior, as the inspector sees it. */
export interface BehaviorInfo {
  class: string;
  /** `src/scenes/Level.ts:3:3`, where `new Bob(…)` is; unset when untraced. */
  site?: string;
  values: Record<string, Json>;
}

const live = new Set<Behavior>();
const byTarget = new WeakMap<object, Behavior[]>();
const sites = new WeakMap<Behavior, ObjectSite>();
let tracing = false;

/** Turns on noting where each behavior is made (the plugin, in dev with the live link). */
export function traceBehaviors(on: boolean): void {
  tracing = on;
}

export abstract class Behavior<
  T extends Phaser.GameObjects.GameObject = Phaser.GameObjects.GameObject,
  S extends object = AnySettings,
> {
  /** The settings, their defaults and ranges. Override in each behavior. */
  static settings: SettingDefs = {};

  readonly target: T;
  readonly scene: Phaser.Scene;
  /** The settings in use: the defaults, then what the constructor was given. Live. */
  readonly s: S;
  private alive = true;
  private started = false;

  constructor(target: T, settings: Partial<S> = {}) {
    this.target = target;
    this.scene = target.scene;
    const defs = (this.constructor as typeof Behavior).settings;
    const values: Record<string, unknown> = {};
    for (const [k, d] of Object.entries(defs)) values[k] = structuredClone(d.default);
    this.s = Object.assign(values, settings) as S;
    live.add(this);
    byTarget.set(target, [...(byTarget.get(target) ?? []), this]);
    if (import.meta.env.DEV && tracing) {
      const names = classNames(this.constructor);
      const at = recordSite(deepStack(), (line) =>
        names.some((n) => line.includes(`at new ${n} `) || line.trimStart().startsWith(`${n}@`)),
      );
      if (at) sites.set(this, at);
    }
    target.once("destroy", this.remove, this);
    this.scene?.sys.events.on("update", this.tick, this);
    this.scene?.sys.events.once("shutdown", this.remove, this);
    // After the subclass's own fields are set.
    queueMicrotask(() => {
      if (this.alive) this.awake?.();
    });
  }

  /** Once, right after construction. */
  awake?(): void;
  /** Once, before the first update. */
  start?(): void;
  /** Every scene update. */
  update?(time: number, delta: number): void;
  /** Once, when the target or the scene is destroyed, or `remove()` is called. */
  destroy?(): void;
  /** A setting was changed while running (a hand edit in Mosim). */
  changed?(names: string[]): void;

  /** Detaches the behavior: no more updates, and `destroy` runs. */
  remove(): void {
    if (!this.alive) return;
    this.alive = false;
    live.delete(this);
    const list = byTarget.get(this.target)?.filter((b) => b !== this);
    if (list) byTarget.set(this.target, list);
    this.target.off("destroy", this.remove, this);
    this.scene?.sys.events.off("update", this.tick, this);
    this.scene?.sys.events.off("shutdown", this.remove, this);
    this.destroy?.();
  }

  private tick(time: number, delta: number): void {
    if (!this.alive) return;
    if (!this.started) {
      this.started = true;
      this.start?.();
    }
    this.update?.(time, delta);
  }
}

function classNames(ctor: unknown): string[] {
  const out: string[] = [];
  let c = ctor as { name?: string } | null;
  while (c && c !== Behavior && c !== Function.prototype) {
    if (c.name) out.push(c.name);
    c = Object.getPrototypeOf(c) as { name?: string } | null;
  }
  return out;
}

/** The behaviors attached to an object. */
export function behaviorsOf(target: object): readonly Behavior[] {
  return byTarget.get(target) ?? [];
}

/** What the inspector shows for an object's behaviors. */
export function behaviorInfo(target: object): BehaviorInfo[] {
  return behaviorsOf(target).map((b) => {
    const site = sites.get(b)?.rec.site;
    return {
      class: b.constructor.name,
      ...(site ? { site } : {}),
      values: { ...(b.s as Record<string, Json>) },
    };
  });
}

/** Sets settings on every live behavior of `cls` made at `site` (a hand edit or its undo). */
export function setBehaviorValues(site: string, cls: string, values: Record<string, Json>): number {
  let n = 0;
  for (const b of live) {
    if (b.constructor.name !== cls || sites.get(b)?.rec.site !== site) continue;
    Object.assign(b.s, values);
    b.changed?.(Object.keys(values));
    n++;
  }
  return n;
}
