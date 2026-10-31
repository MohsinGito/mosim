import type { AnimationState } from '../../../engine/core/animation/AnimationState';
import type { Skeleton } from '../../../engine/core/Skeleton';
import type { SkeletonData } from '../../../engine/core/SkeletonData';
import type { BottomTab } from '../model/app';
import type { DebugFlags } from '../view/debug';
import type { Pointer } from '../view/input';
import type { WorldDraw } from '../view/world-draw';

export type Value = number | boolean | string;

/** What an example script sees each frame. */
export interface ExampleCtx {
  readonly skeleton: Skeleton;
  readonly data: SkeletonData;
  readonly state: AnimationState;
  /** Pointer in world units (y up). */
  readonly pointer: Pointer;
  /** Keys held, lower-case `KeyboardEvent.key` (' ' for space). */
  readonly keys: ReadonlySet<string>;
  /** Keys pressed since the last update. */
  readonly pressed: ReadonlySet<string>;
  /** Current control values by id. */
  readonly values: Record<string, Value>;
  /** Seconds since the example started. */
  readonly time: number;
  /** Per-example scratch state, reset on start. */
  readonly vars: Record<string, unknown>;
  log(message: string): void;
  setSkins(names: string[]): void;
  /** Sets a control's value and updates the panel. */
  set(id: string, v: Value): void;
  /** Advance preview time in fixed steps of `seconds` (0 = every frame). */
  setFixedStep(seconds: number): void;
  /** Re-frames the viewport on the skeleton's current pose. */
  fit(): void;
}

export type Control =
  | { type: 'button'; label: string; run: (ctx: ExampleCtx) => void }
  | { type: 'slider'; id: string; label: string; min: number; max: number; step?: number; value: number;
    change?: (ctx: ExampleCtx, v: number) => void }
  | { type: 'toggle'; id: string; label: string; value: boolean; change?: (ctx: ExampleCtx, v: boolean) => void }
  | { type: 'select'; id: string; label: string; options: string[] | ((ctx: ExampleCtx) => string[]); value: string;
    change?: (ctx: ExampleCtx, v: string) => void }
  | { type: 'hint'; text: string };

/** Showcase effects an example layers on a character: the skeleton file keeps motion only. */
export type ExampleFx = Partial<Pick<Example, 'setup' | 'update' | 'afterApply' | 'draw'>>;

/** A scripted scene: loads a skeleton, sets up animation, then reacts to controls, keys and the pointer. */
export interface Example {
  id: string;
  title: string;
  group: 'Kineto' | 'Getting started' | 'More examples';
  /** Folder in examples/. */
  skeleton: string;
  about: string;
  /** Keys the scene uses; editor shortcuts skip them while it runs. */
  keys?: string[];
  /** The scene uses left-drag itself (no bone picking). */
  pointer?: boolean;
  /** Bottom tab to show (default Tracks). */
  tab?: BottomTab;
  /** View menu overlays to turn on or off. */
  debug?: Partial<DebugFlags>;
  controls?: Control[];
  setup(ctx: ExampleCtx): void;
  update?(ctx: ExampleCtx, dt: number): void;
  /** After animations apply, before world transforms: procedural bone changes. */
  afterApply?(ctx: ExampleCtx): void;
  draw?(ctx: ExampleCtx, d: WorldDraw): void;
}
