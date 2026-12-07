/**
 * Body checks (doc 19, Fit): run on the test poses straight away so a bad elbow shows before
 * anyone animates. Advisory, 0 tokens; `mosim anim lint` prints the same lines.
 */

import type { BodyFile, BuiltBody, Template } from "./body";
import { lookVertices } from "./draw";
import type { Bitmap } from "./raster";
import { type Poser, scaleGoals } from "./solve";

export interface FitIssue {
  code: "fit.fold" | "fit.outside" | "fit.reach" | "fit.no-piece" | "fit.rule";
  /** Piece or joint name. */
  target: string;
  /** Test pose, when it only shows there. */
  pose?: string;
  message: string;
}

const area = (v: ArrayLike<number>, a: number, b: number, c: number) =>
  ((v[b * 2] ?? 0) - (v[a * 2] ?? 0)) * ((v[c * 2 + 1] ?? 0) - (v[a * 2 + 1] ?? 0)) -
  ((v[b * 2 + 1] ?? 0) - (v[a * 2 + 1] ?? 0)) * ((v[c * 2] ?? 0) - (v[a * 2] ?? 0));

/** Share of a mesh piece's triangles turned inside out in the rig's current pose. */
export function foldShare(poser: Poser, piece: number): number {
  const rig = poser.rig;
  const look = rig.lookOf(piece);
  if (look?.type !== "mesh" || !look.weights) return 0;
  const now = lookVertices(rig, rig.data.pieces[piece]?.joint ?? 0, look);
  // Bind triangles: canvas UVs keep the drawn shape (y down, so the sign flips).
  let flipped = 0;
  let total = 0;
  const tri = look.triangles;
  for (let t = 0; t + 2 < tri.length; t += 3) {
    const a = tri[t] ?? 0;
    const b = tri[t + 1] ?? 0;
    const c = tri[t + 2] ?? 0;
    const bind = -area(look.uvs, a, b, c);
    const live = area(now, a, b, c);
    if (Math.abs(bind) < 1e-9) continue;
    total++;
    if (Math.sign(bind) !== Math.sign(live) && Math.abs(live) > 1e-6) flipped++;
  }
  return total ? flipped / total : 0;
}

/** Fit issues for a body: joints off their art, and folds or reach problems in test poses. */
export function fitIssues(
  body: BodyFile,
  built: BuiltBody,
  poser: Poser,
  template: Template,
  bitmaps: Map<string, Bitmap>,
): FitIssue[] {
  const out: FitIssue[] = [];
  // A joint's dot should sit on its own piece (or the piece before it).
  for (const j of body.joints) {
    if (!j.parent) continue;
    const own = body.pieces.filter((p) => p.joint === j.name || p.to === j.name);
    if (own.length === 0) continue;
    const on = own.some((p) => {
      const b = bitmaps.get(p.image);
      if (!b) return true;
      const x = Math.round(j.at[0]);
      const y = Math.round(j.at[1]);
      for (let dy = -6; dy <= 6; dy += 3) {
        for (let dx = -6; dx <= 6; dx += 3) {
          const px = x + dx;
          const py = y + dy;
          if (px < 0 || py < 0 || px >= b.width || py >= b.height) continue;
          if ((b.data[(py * b.width + px) * 4 + 3] ?? 0) > 40) return true;
        }
      }
      return false;
    });
    if (!on) {
      out.push({
        code: "fit.outside",
        target: j.name,
        message: `${j.name} sits outside its piece: drag it onto the joint in the art`,
      });
    }
  }
  // Looks by rule: readable, naming real handles and looks the piece has.
  for (const e of built.ruleErrors) {
    out.push({ code: "fit.rule", target: e.split(":")[0] ?? "", message: `rule ${e}` });
  }
  const handles = new Set(poser.handles.map((h) => h.name));
  for (const p of body.pieces) {
    const looks = new Set([p.name, ...Object.keys(p.looks ?? {})]);
    for (const o of body.outfits ?? []) {
      for (const key of Object.keys(o.looks ?? {})) {
        const [piece, look] = key.split("--");
        if (piece === p.name && look) looks.add(look);
      }
    }
    for (const r of p.rules ?? []) {
      if (!looks.has(r.look)) {
        out.push({
          code: "fit.rule",
          target: p.name,
          message: `${p.name} rule picks "${r.look}", which it has no picture for (looks: ${[...looks].join(", ")})`,
        });
      }
      for (const m of (r.when ?? "").matchAll(/\b(?:pinned|free)\s+(\S+)/g)) {
        if (!handles.has(m[1] ?? "")) {
          out.push({
            code: "fit.rule",
            target: p.name,
            message: `${p.name} rule names handle "${m[1] ?? ""}" (handles: ${[...handles].join(", ")})`,
          });
        }
      }
    }
  }
  const k = built.height / (template.unit || 100);
  for (const test of template.tests) {
    const state = poser.solve(scaleGoals(test.pose as never, k), poser.stance());
    poser.apply(state);
    for (const note of state.notes) {
      out.push({
        code: "fit.reach",
        target: note.split(" ")[0] ?? "",
        pose: test.name,
        message: note,
      });
    }
    body.pieces.forEach((p) => {
      const share = foldShare(poser, built.piece(p.name));
      if (share > 0.03) {
        out.push({
          code: "fit.fold",
          target: p.name,
          pose: test.name,
          message: `${p.name} folds in "${test.name}" (${Math.round(share * 100)}% of the mesh turns over): move ${p.to ?? p.joint} or soften its weights`,
        });
      }
    });
  }
  poser.apply(poser.stance());
  return out;
}
