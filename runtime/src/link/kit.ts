/**
 * The Scenario toolkit (doc 29): what a Scenario's `run(game, mosim)` gets as `mosim`, so getting
 * the game to a moment doesn't need hand-made polling or fixed waits. It waits by the game's own
 * frames and state, the way browser test tools wait for a page, and a wait that never ends fails
 * with what it waited for instead of hanging.
 *
 * ```ts
 * export async function run(game: Phaser.Game, mosim: ScenarioKit) {
 *   mosim.step("start", "The shop", ["200 gold"]);
 *   await mosim.until(() => game.scene.isActive("Shop"), "the shop");
 *   mosim.step("do", "Buy the first item");
 *   await mosim.tap(game.scene.getScene("Shop").buyButton);
 *   await mosim.happened("sound:coin");
 *   await mosim.settled();
 * }
 * ```
 */
import { dispatch, happened as noted, type TakeInput } from "../core/take";
import { type StepKind, trace } from "../core/trace";

/** How long a wait lasts before it fails. Games load their art before their first screen. */
export const WAIT_MS = 30_000;
/** Frames in a row with nothing moving before the game counts as settled. */
const STILL_FRAMES = 3;

export interface WaitOptions {
  /** Milliseconds before the wait fails ([`WAIT_MS`] when absent). */
  timeout?: number;
}

export interface ScenarioKit {
  /**
   * Waits until `check` returns something truthy, checking every frame, and gives it back.
   * `what` names it in the error when it never comes (the check's code when absent).
   */
  until<T>(
    check: () => T | null | undefined | false | 0 | "",
    what?: string,
    options?: WaitOptions,
  ): Promise<T>;
  /** Waits `n` drawn frames (1 when absent). Use it, not milliseconds: frames follow the game. */
  frames(n?: number): Promise<void>;
  /**
   * Waits until the game notes something during this run: `sound:<key>`, `scene:<key>`,
   * `effect:<name>` (the same names a take's "what happened" uses).
   */
  happened(what: string, options?: WaitOptions): Promise<void>;
  /**
   * Taps like a player: at `x, y` in the canvas's own pixels, or at the middle of a game object
   * (Phaser: anything with `getBounds()` in a scene).
   */
  tap(target: unknown, y?: number): Promise<void>;
  /** Presses and releases a key, by its `code` (`"Space"`, `"ArrowLeft"`, `"KeyA"`, `"Enter"`). */
  press(code: string): Promise<void>;
  /**
   * Waits until nothing is moving on its way somewhere: no tween with an end and no camera
   * effect running, for a few frames. Looping idle animations don't count. In a Three.js game
   * Mosim can't see its animations, so this waits a few frames only.
   */
  settled(options?: WaitOptions): Promise<void>;
  /**
   * Names a step so Mosim can show the Scenario as Start → Do → Moment: `start` for the
   * situation it sets up, `do` for what the player does, `moment` for the beat it builds to (the
   * moments the game plays are noted on their own). `details` are short lines under the label.
   */
  step(kind: StepKind, label: string, details?: string[]): void;
}

/** What the toolkit needs from the page and the engine. */
export interface KitDeps {
  /** The canvas the game draws on. */
  canvas: () => HTMLCanvasElement | undefined;
  /** Whether something with an end is still moving (tweens, camera effects). */
  busy?: () => boolean;
  /** A game object's middle in canvas pixels, when the engine knows it. */
  point?: (target: unknown) => { x: number; y: number } | undefined;
  /** Calls back on the next frame (the page's `requestAnimationFrame`). */
  frame?: (done: () => void) => void;
  now?: () => number;
  send?: (input: TakeInput) => void;
}

const KEYS: Record<string, [key: string, keyCode: number]> = {
  Space: [" ", 32],
  Enter: ["Enter", 13],
  Escape: ["Escape", 27],
  Tab: ["Tab", 9],
  Backspace: ["Backspace", 8],
  ShiftLeft: ["Shift", 16],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowUp: ["ArrowUp", 38],
  ArrowRight: ["ArrowRight", 39],
  ArrowDown: ["ArrowDown", 40],
};

/** `key` and `keyCode` for a key's `code`: `KeyA` → `a`/65, `Digit1` → `1`/49. */
export function keyOf(code: string): [key: string, keyCode: number] {
  const named = KEYS[code];
  if (named) return named;
  const letter = /^Key([A-Z])$/.exec(code)?.[1];
  if (letter) return [letter.toLowerCase(), letter.charCodeAt(0)];
  const digit = /^Digit([0-9])$/.exec(code)?.[1];
  if (digit) return [digit, digit.charCodeAt(0)];
  throw new Error(
    `[mosim] press: unknown key code "${code}" (use names like "Space", "KeyA", "ArrowLeft")`,
  );
}

/** `30` for 30 000 ms, `0.1` for 100 ms. */
const seconds = (ms: number) => String(Math.round(ms / 100) / 10);

/** A check's code, short, for the error when it never comes true. */
function describeCheck(check: () => unknown): string {
  const text = String(check).replace(/\s+/g, " ").trim();
  return text.length > 80 ? `${text.slice(0, 77)}…` : text;
}

/** Thrown inside a run that a newer Scenario replaced, so it stops touching the game. */
export class Superseded extends Error {
  constructor() {
    super("[mosim] another Scenario started");
  }
}

/** Only the newest toolkit's run may go on: one game plays one Scenario at a time. */
let newest = 0;

/** A toolkit for one Scenario run: `happened` counts only what is noted after it is made. */
export function makeKit(deps: KitDeps): ScenarioKit {
  const mine = ++newest;
  const onFrame = deps.frame ?? ((done: () => void) => requestAnimationFrame(() => done()));
  // Every wait goes through a frame: a replaced run stops at its next one.
  const frame = (done: () => void, stop: (err: Error) => void) =>
    onFrame(() => (mine === newest ? done() : stop(new Superseded())));
  const now = deps.now ?? (() => performance.now());
  const send = deps.send ?? dispatch;
  const busy = deps.busy ?? (() => false);
  // The play check empties the list before a run starts; Scene view keeps it going.
  const from = noted.list.length;

  const next = () => new Promise<void>((resolve, reject) => frame(resolve, reject));

  const until: ScenarioKit["until"] = (check, what, options) =>
    new Promise((resolve, reject) => {
      const limit = options?.timeout ?? WAIT_MS;
      const start = now();
      const look = () => {
        let value: ReturnType<typeof check>;
        try {
          value = check();
        } catch (err) {
          reject(err);
          return;
        }
        if (value) {
          resolve(value as never);
          return;
        }
        if (now() - start >= limit) {
          reject(
            new Error(
              `[mosim] still waiting after ${seconds(limit)} s for ${what ?? describeCheck(check)}`,
            ),
          );
          return;
        }
        frame(look, reject);
      };
      look();
    });

  const toClient = (x: number, y: number) => {
    const canvas = deps.canvas();
    if (!canvas) throw new Error("[mosim] tap: the game has no canvas yet");
    const rect = canvas.getBoundingClientRect();
    return {
      x: rect.left + (x * rect.width) / (canvas.width || rect.width || 1),
      y: rect.top + (y * rect.height) / (canvas.height || rect.height || 1),
    };
  };

  return {
    until,
    step(kind, label, details) {
      trace.step(kind, label, details);
    },
    async frames(n = 1) {
      for (let i = 0; i < n; i++) await next();
    },
    async happened(what, options) {
      await until(
        () => noted.list.slice(noted.list.length < from ? 0 : from).includes(what),
        `"${what}" to happen`,
        options,
      );
    },
    async tap(target, y) {
      const at =
        typeof target === "number" && typeof y === "number"
          ? { x: target, y }
          : deps.point?.(target);
      if (!at) throw new Error("[mosim] tap: give x, y in canvas pixels, or a game object");
      const { x: cx, y: cy } = toClient(at.x, at.y);
      const base = { x: cx, y: cy, button: 0 } as const;
      send({ kind: "pointer", type: "pointermove", ...base, buttons: 0 });
      send({ kind: "pointer", type: "pointerdown", ...base, buttons: 1 });
      await next();
      send({ kind: "pointer", type: "pointerup", ...base, buttons: 0 });
      await next();
    },
    async press(code) {
      const [key, keyCode] = keyOf(code);
      send({ kind: "key", type: "keydown", key, code, keyCode });
      await next();
      send({ kind: "key", type: "keyup", key, code, keyCode });
      await next();
    },
    async settled(options) {
      let still = 0;
      await until(
        () => {
          still = busy() ? 0 : still + 1;
          return still >= STILL_FRAMES;
        },
        "the game to stop moving (a tween or camera effect kept running)",
        options,
      );
    },
  };
}
