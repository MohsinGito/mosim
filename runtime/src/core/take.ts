/**
 * Takes (doc 18, side by side): what the player pressed since a scenario started, so Mosim can
 * play the same moment twice, once with the old values and once with the new, in two copies of
 * the game. A take is the scenario it starts from, a random seed and the input events with their
 * time from the start. Dev only: the live link records and replays; production never loads this.
 */

/** One input event, `t` ms after the take started. Pointer points are page (client) pixels. */
export type TakeEvent =
  | {
      t: number;
      kind: "key";
      type: "keydown" | "keyup";
      key: string;
      code: string;
      keyCode: number;
    }
  | {
      t: number;
      kind: "pointer";
      type: "pointerdown" | "pointermove" | "pointerup";
      x: number;
      y: number;
      button: number;
      buttons: number;
    };

/** An event before it has its time. */
export type TakeInput = TakeEvent extends infer E
  ? E extends TakeEvent
    ? Omit<E, "t">
    : never
  : never;

export interface Take {
  /** The scenario it starts from; none: it starts from the page load. */
  scenario: string | null;
  /** Seeds `Math.random` (and the engine's own random) when the take starts. */
  seed: number;
  events: TakeEvent[];
  /** How long it ran, ms. */
  ms: number;
  /** What happened during it, in order (`sound:jump`, `effect:shake`, `scene:Level`; doc 29). */
  happened?: string[];
  /** The page's size when it was recorded (CSS px): a replay uses the same. */
  width?: number;
  height?: number;
}

/**
 * What happened since the take started (doc 29): sounds played, effects run, scenes started. The
 * engine hooks note them; a replay compares its list with the take's ("did the thing happen").
 */
export const happened = {
  list: [] as string[],
  reset(): void {
    this.list = [];
  },
  note(what: string): void {
    if (this.list.length < MAX_EVENTS) this.list.push(what);
    const at = what.indexOf(":");
    played.note(what.slice(0, at), what.slice(at + 1));
  },
};

/** One thing that played, at the page's clock (`performance.now()`, ms). */
export interface Played {
  t: number;
  /** `moment`, `layer` (one layer of a feel file), `sound`, `effect`, `scene`. */
  kind: string;
  /** The moment's id, the layer's type, the sound's key… */
  id: string;
  /** A layer's label in its feel file. */
  label?: string;
  /** The moment a layer belongs to. */
  of?: string;
}

/**
 * When each thing played (dev only), for Mosim's `show`: it reads the list while it steps the
 * page's clock frame by frame, so the times are the game's own.
 */
export const played = {
  list: [] as Played[],
  reset(): void {
    this.list = [];
  },
  note(kind: string, id: string, label?: string, of?: string): void {
    if (this.list.length >= MAX_EVENTS) return;
    this.list.push({
      t: typeof performance === "undefined" ? 0 : performance.now(),
      kind,
      id,
      ...(label ? { label } : {}),
      ...(of ? { of } : {}),
    });
  },
};

/** Notes one layer of a feel file as it starts (dev only). */
export function noteLayer(
  dev: boolean,
  feel: Record<string, unknown>,
  layer: Record<string, unknown>,
): void {
  if (!dev) return;
  const s = (v: unknown) => (typeof v === "string" ? v : undefined);
  played.note("layer", s(layer.type) ?? "?", s(layer.label), s(feel.moment) ?? s(feel.id));
}

/** What the take had that the replay didn't: each distinct thing must happen at least once. */
export function missingFrom(take: readonly string[], replayed: readonly string[]): string[] {
  const seen = new Set(replayed);
  return [...new Set(take)].filter((w) => !seen.has(w));
}

/** Longest take kept: past this the take stops growing (the replay ends there). */
export const TAKE_MAX_MS = 120_000;
const MAX_EVENTS = 6000;
/** Moves closer than this are dropped (about one per frame). */
const MOVE_MS = 14;

/** Mulberry32: small, fast and the same everywhere. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Records the player's keys and pointer from the page. `start` begins a new take (a scenario
 * jump, a scene restart, the page load); events the replay makes are never recorded.
 */
export class Recorder {
  private take: Take = { scenario: null, seed: 1, events: [], ms: 0 };
  private started = 0;
  private lastMove = -Infinity;
  private off: (() => void) | undefined;

  constructor(
    private readonly now: () => number = () => performance.now(),
    /** Seeds the game's randomness at the start of every take. */
    private readonly seed: (n: number) => void = () => {},
  ) {}

  /** Listens on the page (capture phase, so the game can't swallow anything first). */
  attach(target: Window = window): () => void {
    const key = (e: KeyboardEvent) => {
      if (!e.isTrusted || e.repeat) return;
      this.push({
        kind: "key",
        type: e.type as "keydown" | "keyup",
        key: e.key,
        code: e.code,
        keyCode: e.keyCode,
      });
    };
    const pointer = (e: PointerEvent) => {
      if (!e.isTrusted) return;
      this.push({
        kind: "pointer",
        type: e.type as "pointerdown" | "pointermove" | "pointerup",
        x: e.clientX,
        y: e.clientY,
        button: e.button,
        buttons: e.buttons,
      });
    };
    const kinds = ["keydown", "keyup"] as const;
    const points = ["pointerdown", "pointermove", "pointerup"] as const;
    for (const k of kinds) target.addEventListener(k, key, true);
    for (const p of points) target.addEventListener(p, pointer, true);
    this.off = () => {
      for (const k of kinds) target.removeEventListener(k, key, true);
      for (const p of points) target.removeEventListener(p, pointer, true);
    };
    return this.off;
  }

  /** A new take from here, seeded the same way every time it is replayed. */
  start(scenario: string | null, seed = Math.floor(Math.random() * 2 ** 31)): void {
    this.started = this.now();
    this.lastMove = -Infinity;
    this.take = { scenario, seed, events: [], ms: 0 };
    this.seed(seed);
    happened.reset();
  }

  push(e: TakeInput): void {
    const t = Math.round(this.now() - this.started);
    if (t > TAKE_MAX_MS || this.take.events.length >= MAX_EVENTS) return;
    if (e.type === "pointermove") {
      if (t - this.lastMove < MOVE_MS) return;
      this.lastMove = t;
    }
    this.take.events.push({ ...e, t } as TakeEvent);
  }

  /** The take so far. */
  current(): Take {
    return {
      ...this.take,
      events: this.take.events.slice(),
      ms: Math.min(TAKE_MAX_MS, Math.round(this.now() - this.started)),
      happened: happened.list.slice(),
      ...(typeof window === "undefined"
        ? {}
        : { width: window.innerWidth, height: window.innerHeight }),
    };
  }
}

/** Sets `Math.random` to a seeded generator; returns how to put the old one back. */
export function seedMath(seed: number): () => void {
  const original = Math.random;
  Math.random = seeded(seed);
  return () => {
    Math.random = original;
  };
}

/**
 * Plays a take's events back into the page on their times, frame by frame. Keys go to the
 * focused element (they bubble to `window`, where engines listen); pointer events (and the mouse
 * events engines like Phaser read) go to the element under the point. Returns a stop function.
 */
export function replay(take: Take, onDone?: () => void): () => void {
  const start = performance.now();
  let next = 0;
  let frame = 0;
  const tick = () => {
    const t = performance.now() - start;
    while (next < take.events.length && (take.events[next]?.t ?? Infinity) <= t) {
      const e = take.events[next++];
      if (e) dispatch(e);
    }
    if (next < take.events.length || t < take.ms) frame = requestAnimationFrame(tick);
    else onDone?.();
  };
  frame = requestAnimationFrame(tick);
  return () => cancelAnimationFrame(frame);
}

const MOUSE: Record<string, string> = {
  pointerdown: "mousedown",
  pointermove: "mousemove",
  pointerup: "mouseup",
};

/** Sends one input to the page as the player's own would arrive (a take's replay, a Scenario's `tap`). */
export function dispatch(e: TakeInput): void {
  if (e.kind === "key") {
    const ev = new KeyboardEvent(e.type, { key: e.key, code: e.code, bubbles: true });
    // Engines still read `keyCode`; the constructor leaves it 0.
    Object.defineProperty(ev, "keyCode", { get: () => e.keyCode });
    Object.defineProperty(ev, "which", { get: () => e.keyCode });
    (document.activeElement ?? document.body).dispatchEvent(ev);
    return;
  }
  const target = document.elementFromPoint(e.x, e.y) ?? document.body;
  const init = {
    clientX: e.x,
    clientY: e.y,
    button: e.button,
    buttons: e.buttons,
    bubbles: true,
    cancelable: true,
  };
  target.dispatchEvent(
    new PointerEvent(e.type, { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true }),
  );
  const mouse = MOUSE[e.type];
  if (mouse) target.dispatchEvent(new MouseEvent(mouse, init));
}
