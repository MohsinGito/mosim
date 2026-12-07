/**
 * Weight painting (doc 19, Curves/masters): fix a bendy piece's automatic inside-the-shape
 * weights by hand. A brush adds or removes one joint's pull, or smooths towards the neighbours,
 * with a soft falloff. Weights stay normalized with at most four joints per vertex, and the mesh
 * is marked `painted` so a re-fit keeps it.
 */

import type { BodyMesh } from "./body";
import type { Pt } from "./geom";

export type PaintMode = "add" | "remove" | "smooth";

export interface Brush {
  /** Canvas pixels (the parts images' space, y down). */
  at: Pt;
  radius: number;
  /** 0..1 per dab. */
  strength: number;
  mode: PaintMode;
}

const MAX_INFLUENCES = 4;

/** A joint's weight on a vertex (0 when it has none). */
export function weightOf(mesh: BodyMesh, vertex: number, joint: string): number {
  return mesh.weights[vertex]?.find(([n]) => n === joint)?.[1] ?? 0;
}

/** Soft brush falloff: 1 at the centre, 0 at the rim. */
function falloff(d: number, r: number): number {
  if (d >= r) return 0;
  const u = 1 - (d / r) ** 2;
  return u * u;
}

/** Normalized, at most four, tiny ones dropped (the biggest stays when all are tiny). */
function tidy(list: Map<string, number>): [string, number][] {
  const sorted = [...list].filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1]);
  const kept = sorted.slice(0, MAX_INFLUENCES).filter(([, w], i) => i === 0 || w >= 0.002);
  const sum = kept.reduce((s, [, w]) => s + w, 0);
  if (sum <= 0) return [];
  return kept.map(([n, w]) => [n, Math.round((w / sum) * 10000) / 10000]);
}

/** Vertex neighbours from the triangles. */
function neighbours(mesh: BodyMesh): Set<number>[] {
  const count = mesh.vertices.length / 2;
  const out = Array.from({ length: count }, () => new Set<number>());
  const t = mesh.triangles;
  for (let i = 0; i + 2 < t.length; i += 3) {
    const a = t[i] ?? 0;
    const b = t[i + 1] ?? 0;
    const c = t[i + 2] ?? 0;
    out[a]?.add(b).add(c);
    out[b]?.add(a).add(c);
    out[c]?.add(a).add(b);
  }
  return out;
}

/** One dab of the brush for `joint`; returns a new mesh (marked painted) and how many vertices changed. */
export function paintWeights(
  mesh: BodyMesh,
  joint: string,
  brush: Brush,
): { mesh: BodyMesh; changed: number } {
  const count = mesh.vertices.length / 2;
  const weights = mesh.weights.map((w) => w.map(([n, v]) => [n, v] as [string, number]));
  const near = neighbours(mesh);
  let changed = 0;
  for (let v = 0; v < count; v++) {
    const dx = (mesh.vertices[v * 2] ?? 0) - brush.at[0];
    const dy = (mesh.vertices[v * 2 + 1] ?? 0) - brush.at[1];
    const k = falloff(Math.hypot(dx, dy), brush.radius) * Math.max(0, Math.min(1, brush.strength));
    if (k <= 0) continue;
    const have = new Map(mesh.weights[v] ?? []);
    if (brush.mode === "smooth") {
      const ns = [...(near[v] ?? [])];
      if (!ns.length) continue;
      const avg = new Map<string, number>();
      for (const n of ns) {
        for (const [j, w] of mesh.weights[n] ?? []) avg.set(j, (avg.get(j) ?? 0) + w / ns.length);
      }
      const names = new Set([...have.keys(), ...avg.keys()]);
      for (const j of names) {
        have.set(j, (have.get(j) ?? 0) * (1 - k) + (avg.get(j) ?? 0) * k);
      }
    } else {
      const w = have.get(joint) ?? 0;
      const next = brush.mode === "add" ? w + (1 - w) * k : w * (1 - k);
      const others = 1 - w;
      const rest = 1 - next;
      // The others share what is left, in proportion; a lone joint can't be removed.
      if (others <= 1e-6) {
        if (brush.mode === "remove") continue;
      } else {
        for (const [j, x] of have) if (j !== joint) have.set(j, (x / others) * rest);
      }
      have.set(joint, next);
    }
    const tidied = tidy(have);
    if (!tidied.length) continue;
    weights[v] = tidied;
    changed++;
  }
  return { mesh: { ...mesh, weights, painted: true }, changed };
}

/** The vertices a brush at `at` would touch (editor preview). */
export function brushVertices(mesh: BodyMesh, at: Pt, radius: number): number[] {
  const out: number[] = [];
  for (let v = 0; v < mesh.vertices.length / 2; v++) {
    const d = Math.hypot(
      (mesh.vertices[v * 2] ?? 0) - at[0],
      (mesh.vertices[v * 2 + 1] ?? 0) - at[1],
    );
    if (d < radius) out.push(v);
  }
  return out;
}

/** Joints that pull on any vertex of the mesh, strongest first. */
export function meshJoints(mesh: BodyMesh): string[] {
  const total = new Map<string, number>();
  for (const w of mesh.weights) for (const [j, x] of w) total.set(j, (total.get(j) ?? 0) + x);
  return [...total].sort((a, b) => b[1] - a[1]).map(([j]) => j);
}
