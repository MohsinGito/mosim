/**
 * X-ray (doc 19, engine split): what a posed rig is made of, as plain lines in world space (rig space,
 * y up), for editors, contact sheets and `mosim show move:… --xray`: joints, picture boxes, mesh
 * outlines and triangles, hit boxes, paths, points and masks. Draw it with `drawXray` (software)
 * or any line renderer.
 */

import { lookVertices } from "./draw";
import type { Rgba } from "./model";
import type { Rig } from "./pose";
import { type Bitmap, line } from "./raster";
import type { View } from "./webgl";

export interface XrayLine {
  /** What it shows: `joint`, `region`, `hull`, `triangles`, `box`, `path`, `point`, `clip`. */
  kind: "joint" | "region" | "hull" | "triangles" | "box" | "path" | "point" | "clip";
  /** The joint or piece it belongs to. */
  name: string;
  /** World x, y pairs, joined in order. */
  points: Float32Array;
  closed: boolean;
  color: Rgba;
}

export interface XrayOptions {
  /** Kinds to leave out. */
  skip?: XrayLine["kind"][];
}

/** Colours per kind (the editor's x-ray uses these too). */
export const XRAY_COLORS: Record<XrayLine["kind"], Rgba> = {
  joint: [1, 0.35, 0.3, 0.9],
  region: [0.45, 0.65, 1, 0.6],
  hull: [1, 0.85, 0.3, 0.8],
  triangles: [1, 0.85, 0.3, 0.25],
  box: [0.3, 1, 0.45, 0.9],
  path: [1, 0.5, 1, 0.9],
  point: [0.3, 1, 1, 0.9],
  clip: [0.85, 0.45, 1, 0.9],
};

const RAD = Math.PI / 180;

/** The x-ray lines of a posed rig (call after `rig.update`). */
export function xrayList(rig: Rig, options: XrayOptions = {}): XrayLine[] {
  const skip = new Set(options.skip ?? []);
  const out: XrayLine[] = [];
  const add = (kind: XrayLine["kind"], name: string, pts: ArrayLike<number>, closed: boolean) => {
    if (!skip.has(kind) && pts.length >= 4) {
      out.push({ kind, name, points: Float32Array.from(pts), closed, color: XRAY_COLORS[kind] });
    }
  };
  rig.data.pieces.forEach((p, i) => {
    if (!rig.active[p.joint]) return;
    const look = rig.lookOf(i);
    if (!look) return;
    const deform = rig.deform.get(`${i}|${rig.looks[i]}`);
    switch (look.type) {
      case "region": {
        const corners: number[] = [];
        const hw = (look.width / 2) * look.scaleX;
        const hh = (look.height / 2) * look.scaleY;
        const c = Math.cos(look.rotate * RAD);
        const s = Math.sin(look.rotate * RAD);
        for (const [x, y] of [
          [-hw, -hh],
          [-hw, hh],
          [hw, hh],
          [hw, -hh],
        ] as const) {
          corners.push(...rig.toWorld(p.joint, look.x + x * c - y * s, look.y + x * s + y * c));
        }
        add("region", p.name, corners, true);
        break;
      }
      case "mesh": {
        const v = lookVertices(rig, p.joint, look, deform);
        add("hull", p.name, v.subarray(0, look.hull * 2), true);
        const tri: number[] = [];
        for (let t = 0; t + 2 < look.triangles.length; t += 3) {
          for (const k of [0, 1, 1, 2, 2, 0]) {
            const vi = look.triangles[t + k] ?? 0;
            tri.push(v[vi * 2] ?? 0, v[vi * 2 + 1] ?? 0);
          }
        }
        // Every triangle edge as its own pair of points.
        add("triangles", p.name, tri, false);
        break;
      }
      case "box":
        add("box", p.name, lookVertices(rig, p.joint, look, deform), true);
        break;
      case "clip":
        add("clip", p.name, lookVertices(rig, p.joint, look, deform), true);
        break;
      case "point": {
        const [x, y] = rig.toWorld(p.joint, look.x, look.y);
        const [dx, dy] = rig.toWorld(
          p.joint,
          look.x + Math.cos(look.rotate * RAD) * 12,
          look.y + Math.sin(look.rotate * RAD) * 12,
        );
        add("point", p.name, [x, y, dx, dy], false);
        break;
      }
      case "path": {
        const v = lookVertices(rig, p.joint, look, deform, new Float64Array(look.count * 2));
        const knots = look.count / 3;
        const curves = look.closed ? knots : knots - 1;
        const pts: number[] = [];
        for (let c = 0; c < curves; c++) {
          // Knot point, out handle, in handle of the next knot, next point.
          const at = (k: number) => {
            const i = ((c * 3 + 1 + k) % look.count) * 2;
            return [v[i] ?? 0, v[i + 1] ?? 0] as const;
          };
          const [x0, y0] = at(0);
          const [x1, y1] = at(1);
          const [x2, y2] = at(2);
          const [x3, y3] = at(3);
          for (let s = 0; s <= 16; s++) {
            const t = s / 16;
            const u = 1 - t;
            pts.push(
              u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
              u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
            );
          }
        }
        add("path", p.name, pts, false);
        break;
      }
    }
  });
  rig.data.joints.forEach((j, i) => {
    if (!rig.active[i]) return;
    const [x, y] = rig.origin(i);
    const [tx, ty] = j.length > 0 ? rig.tip(i) : rig.toWorld(i, 4, 0);
    add("joint", j.name, [x, y, tx, ty], false);
  });
  return out;
}

/** Draws x-ray lines into a software target with the same view as `rasterize`. */
export function drawXray(target: Bitmap, lines: XrayLine[], view: View): void {
  const toX = (x: number) => (x - view.x) * view.zoom + target.width / 2;
  const toY = (y: number) => target.height / 2 - (y - view.y) * view.zoom;
  for (const l of lines) {
    const p = l.points;
    const n = p.length / 2;
    const thick = l.kind === "joint" ? 2 : 1;
    const step = l.kind === "triangles" || l.kind === "point" || l.kind === "joint" ? 2 : 1;
    for (let i = 0; i + 1 < n; i += step) {
      line(
        target,
        toX(p[i * 2] ?? 0),
        toY(p[i * 2 + 1] ?? 0),
        toX(p[i * 2 + 2] ?? 0),
        toY(p[i * 2 + 3] ?? 0),
        l.color,
        thick,
      );
    }
    if (l.closed && n > 2) {
      line(
        target,
        toX(p[n * 2 - 2] ?? 0),
        toY(p[n * 2 - 1] ?? 0),
        toX(p[0] ?? 0),
        toY(p[1] ?? 0),
        l.color,
        thick,
      );
    }
  }
}
