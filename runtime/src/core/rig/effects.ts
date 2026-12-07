/**
 * Draw-time effects on a live rig (doc 19, engine split): they move the drawn corners only, never
 * the joints. Jitter shakes every corner a little (rage, cold); swirl twists everything near a
 * point (a portal, a vortex), most at the centre.
 */

import type { DrawCommand } from "./draw";

export type Effect =
  | { kind: "jitter"; x: number; y: number }
  | {
      kind: "swirl";
      /** Centre, rig space (y up). */
      x: number;
      y: number;
      radius: number;
      /** Turn at the centre, degrees. */
      angle: number;
    };

/** Moves the corners of a draw list in place. `random` is 0..1 (pass a seeded one for tests). */
export function applyEffect(
  list: DrawCommand[],
  effect: Effect,
  random: () => number = Math.random,
): void {
  for (const c of list) {
    if (c.kind !== "draw") continue;
    // Corners may be shared with a cache: write to a copy.
    const p = Float32Array.from(c.positions);
    for (let i = 0; i + 1 < p.length; i += 2) {
      const x = p[i] ?? 0;
      const y = p[i + 1] ?? 0;
      if (effect.kind === "jitter") {
        // Triangular noise: small moves are more likely than big ones.
        p[i] = x + (random() - random()) * effect.x;
        p[i + 1] = y + (random() - random()) * effect.y;
        continue;
      }
      const dx = x - effect.x;
      const dy = y - effect.y;
      const d = Math.hypot(dx, dy);
      if (d >= effect.radius || effect.radius <= 0) continue;
      const k = (effect.radius - d) / effect.radius;
      // Eases out: the twist grows fast toward the centre.
      const theta = ((effect.angle * Math.PI) / 180) * (1 - (1 - k) * (1 - k));
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      p[i] = cos * dx - sin * dy + effect.x;
      p[i + 1] = sin * dx + cos * dy + effect.y;
    }
    c.positions = p;
  }
}

/**
 * An effect from an `fx` beat's value: `jitter x y`, `swirl angle radius [x y]`, or `none`.
 * Anything else is not an effect (the game's own fx).
 */
export function effectOf(value: string): Effect | null | undefined {
  const [kind, ...rest] = value.trim().split(/[\s,:]+/);
  const n = rest.map(Number);
  if (kind === "none") return null;
  if (kind === "jitter") return { kind: "jitter", x: n[0] ?? 2, y: n[1] ?? n[0] ?? 2 };
  if (kind === "swirl")
    return { kind: "swirl", angle: n[0] ?? 180, radius: n[1] ?? 100, x: n[2] ?? 0, y: n[3] ?? 0 };
  return undefined;
}
