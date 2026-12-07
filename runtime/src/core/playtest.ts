/**
 * Retention in the browser (doc 22): what both dev plays (over the live link) and playtest builds
 * need from the page (hidden tabs, errors, a play-time heartbeat, long frames, strip inputs), split
 * tests' variant assignment, and the playtest upload to a target's `collect` URL.
 */
import type { JsonObject } from "./json";
import type { Retention, RetentionEvent } from "./retention";

/** A heartbeat keeps play time current while nothing is marked. */
export const RETENTION_TICK_MS = 15_000;
/** Events are sent at most this often (a burst of marks is one message). */
export const RETENTION_FLUSH_MS = 1000;

/** One split test (`.mosim/content/ops/split-tests.json`, doc 22). */
export interface SplitTest {
  id: string;
  /** The config file whose presets are the variants. */
  config: string;
  /** Preset names; `base` is the file's own values. */
  variants: string[];
  status?: "running" | "stopped" | "applied";
}

/** The running tests in the `split-tests` ops file. */
export function runningTests(file: unknown): SplitTest[] {
  const tests = (file as JsonObject | undefined)?.tests;
  if (!Array.isArray(tests)) return [];
  return tests.flatMap((t): SplitTest[] => {
    const o = t as JsonObject | null;
    const id = o?.id;
    const config = o?.config;
    const variants = Array.isArray(o?.variants)
      ? o.variants.filter((v): v is string => typeof v === "string")
      : [];
    const status = o?.status ?? "running";
    if (typeof id !== "string" || typeof config !== "string" || variants.length < 2) return [];
    if (status !== "running") return [];
    return [{ id, config, variants, status: "running" }];
  });
}

/** FNV-1a 32: the same player always lands in the same variant. */
export function stableHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Each running test's variant for this player, by a stable hash of player and test. */
export function assignVariants(player: string, tests: SplitTest[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of tests)
    out[t.id] = t.variants[stableHash(`${player}:${t.id}`) % t.variants.length] as string;
  return out;
}

/**
 * Watches the page for a recording `Retention`: hidden tabs (not play time; hiding ends the
 * session, which may keep a strip), errors, a heartbeat, long frames and presses for strips.
 * `onHidden` runs after the session ended (flush what's pending there).
 */
export function watchPage(retention: Retention, onHidden: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const onVisibility = () => {
    const hidden = document.visibilityState === "hidden";
    retention.setHidden(hidden);
    if (hidden) {
      retention.endSession();
      onHidden();
    }
  };
  const onError = (e: ErrorEvent) => retention.error(e.message);
  const where = (e: PointerEvent) => ({
    x: Math.round((e.clientX / Math.max(1, window.innerWidth)) * 1000) / 1000,
    y: Math.round((e.clientY / Math.max(1, window.innerHeight)) * 1000) / 1000,
  });
  const onDown = (e: PointerEvent) => retention.stripInput({ kind: "down", ...where(e) });
  const onUp = (e: PointerEvent) => retention.stripInput({ kind: "up", ...where(e) });
  const onKey = (e: KeyboardEvent) => {
    // Never what a player types into a field (a name, a chat line).
    const el = e.target as HTMLElement | null;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    if (!e.repeat) retention.stripInput({ kind: "key", key: e.key });
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("error", onError);
  if (retention.strips) {
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("keydown", onKey, true);
  }
  retention.setHidden(document.visibilityState === "hidden");
  retention.begin();
  const tick = setInterval(() => retention.tick(), RETENTION_TICK_MS);
  let last = performance.now();
  let frame = requestAnimationFrame(function loop(now) {
    // A hidden tab pauses frames; that gap isn't a long frame.
    if (document.visibilityState === "visible") retention.frame(now - last);
    last = now;
    // Adapters offer the canvas right after they render; this covers games that render a 2D
    // canvas (or keep the drawing buffer) on their own loop.
    if (retention.strips) retention.stripFrame(document.querySelector("canvas") ?? undefined);
    frame = requestAnimationFrame(loop);
  });
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("error", onError);
    window.removeEventListener("pointerdown", onDown, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("keydown", onKey, true);
    clearInterval(tick);
    cancelAnimationFrame(frame);
  };
}

/** Posts JSON to the collector; on a hiding page a beacon outlives it. */
function post(url: string, body: unknown, leaving: boolean): void {
  const text = JSON.stringify(body);
  try {
    if (leaving && typeof navigator !== "undefined" && navigator.sendBeacon) {
      if (navigator.sendBeacon(url, new Blob([text], { type: "text/plain" }))) return;
    }
    void fetch(url, {
      method: "POST",
      body: text,
      // text/plain keeps it a simple request (no CORS preflight to the game's collector).
      headers: { "content-type": "text/plain" },
      keepalive: true,
    }).catch(() => {});
  } catch {
    // a collector that's down never breaks the game
  }
}

/**
 * Playtest builds with a `collect` URL: events go there as `{ player, events }` and strips as
 * `{ player, strip }`, batched once a second and on hide. The game's backend keeps them; its
 * `retention.events` adapter hands them back to Mosim. Mosim hosts nothing.
 */
export function forwardPlaytest(retention: Retention, collect: string): () => void {
  let pending: RetentionEvent[] = [];
  let player = retention.playerId;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = (leaving = false) => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    if (pending.length === 0) return;
    post(collect, { player, events: pending }, leaving);
    pending = [];
  };
  const offEvents = retention.onEvents((p, events) => {
    if (p !== player) flush();
    player = p;
    pending.push(...events);
    if (timer === null) timer = setTimeout(() => flush(), RETENTION_FLUSH_MS);
  });
  const offStrip = retention.onStrip((p, strip) => post(collect, { player: p, strip }, true));
  const offPage = watchPage(retention, () => flush(true));
  return () => {
    flush();
    offEvents();
    offStrip();
    offPage();
  };
}
