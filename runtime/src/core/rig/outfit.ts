/**
 * Outfits and parts (doc 19, A7): what the art agent needs to draw parts that fit (a guide picture
 * and its key), registering a folder of drawn parts as an outfit, and the checks that say whether an
 * outfit fits the body and the moves. 0 tokens; `mosim anim parts|outfit` print the results.
 */

import {
  type BodyFile,
  type BodyOutfit,
  type BodyPiece,
  type BuiltBody,
  bodyImages,
  TINT_SUFFIX,
} from "./body";
import { opaqueBox } from "./geom";
import { goalsOf, type MoveFile } from "./move";
import { type Bitmap, blank, line } from "./raster";
import type { Poser } from "./solve";

type Box = [number, number, number, number];

/** `hand_f--fist` → base `hand_f`, look `fist` (as the Rust fit splits part names). */
function splitPartName(name: string): { base: string; look: string | null } {
  const i = name.indexOf("--");
  return i < 0 ? { base: name, look: null } : { base: name.slice(0, i), look: name.slice(i + 2) };
}

/** A valid piece or look name from a file stem. */
function cleanName(name: string): string {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9_.]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "");
  return s || "part";
}

export interface OutfitIssue {
  code:
    | "outfit.image"
    | "outfit.size"
    | "outfit.empty"
    | "outfit.fit"
    | "outfit.piece"
    | "outfit.dangle"
    | "outfit.tint"
    | "outfit.look";
  outfit: string;
  target?: string;
  message: string;
}

const area = (b: Box) => Math.max(0, b[2]) * Math.max(0, b[3]);

function overlap(a: Box, b: Box): number {
  const x0 = Math.max(a[0], b[0]);
  const y0 = Math.max(a[1], b[1]);
  const x1 = Math.min(a[0] + a[2], b[0] + b[2]);
  const y1 = Math.min(a[1] + a[3], b[1] + b[3]);
  return Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
}

const boxOf = (img: Bitmap | undefined): Box | null => (img ? opaqueBox(img) : null);

/** Looks the moves ask for, by piece (from hand/foot/head goals with a `look`). */
export function looksUsed(
  body: BodyFile,
  built: BuiltBody,
  moves: MoveFile[],
): Map<string, Set<string>> {
  const byJoint = new Map<string, Set<string>>();
  for (const m of moves) {
    for (const p of m.poses) {
      for (const [joint, g] of Object.entries(goalsOf(p))) {
        if (!g.look || ["open", "default", "back", "up", "down", "forward"].includes(g.look))
          continue;
        const set = byJoint.get(joint) ?? new Set();
        set.add(g.look);
        byJoint.set(joint, set);
      }
    }
  }
  const out = new Map<string, Set<string>>();
  for (const piece of body.pieces) {
    const looks = byJoint.get(piece.joint);
    if (!looks || built.joint(piece.joint) < 0) continue;
    // Only pieces that already have one of these looks (a fist on the hand, not on the sleeve).
    const has = [...looks].filter((l) => piece.looks?.[l]);
    if (has.length) out.set(piece.name, new Set(has));
  }
  return out;
}

/** Whether an outfit fits the body (sizes, places, pieces, dangles, tints) and the moves' looks. */
export function outfitIssues(
  body: BodyFile,
  built: BuiltBody,
  images: Map<string, Bitmap>,
  moves: MoveFile[],
): OutfitIssue[] {
  const out: OutfitIssue[] = [];
  const [cw, ch] = body.canvas ?? [1024, 1024];
  const pieces = new Map(body.pieces.map((p) => [p.name, p]));
  const dangles = new Set((body.dangles ?? []).map((d) => d.name));
  const used = looksUsed(body, built, moves);
  const checkImage = (o: string, target: string, path: string, base?: BodyPiece) => {
    const img = images.get(path);
    if (!img) {
      out.push({
        code: "outfit.image",
        outfit: o,
        target,
        message: `${o}: ${target} points at ${path}, which doesn't exist`,
      });
      return;
    }
    if (img.width !== cw || img.height !== ch) {
      out.push({
        code: "outfit.size",
        outfit: o,
        target,
        message: `${o}: ${path} is ${img.width}×${img.height}; parts are drawn in place on the ${cw}×${ch} canvas`,
      });
      return;
    }
    const box = boxOf(img);
    if (!box) {
      out.push({
        code: "outfit.empty",
        outfit: o,
        target,
        message: `${o}: ${path} is empty (fully transparent)`,
      });
      return;
    }
    const baseBox = base ? (base.box ?? boxOf(images.get(base.image))) : null;
    if (baseBox && area(baseBox) > 0) {
      const share = overlap(box, baseBox) / Math.min(area(box), area(baseBox));
      if (share < 0.5) {
        out.push({
          code: "outfit.fit",
          outfit: o,
          target,
          message: `${o}: ${target} sits off the body's ${base?.name} (${Math.round(share * 100)}% overlap): draw it in place over parts/${base?.name}`,
        });
      }
    }
  };
  for (const o of body.outfits ?? []) {
    for (const [key, image] of Object.entries(o.looks ?? {})) {
      const { base: name, look } = splitPartName(key);
      const piece = pieces.get(name);
      if (!piece) {
        out.push({
          code: "outfit.piece",
          outfit: o.name,
          target: key,
          message: `${o.name}: looks name ${name}, which isn't a piece`,
        });
        continue;
      }
      const path = piece.looks?.[image] ?? image;
      if (!path.includes("/")) continue;
      checkImage(o.name, key, path, piece);
      // Swapping a piece's picture without the looks the moves use shows the bare look there.
      if (!look) {
        for (const l of used.get(name) ?? []) {
          if (!o.looks?.[`${name}--${l}`]) {
            out.push({
              code: "outfit.look",
              outfit: o.name,
              target: name,
              message: `${o.name} redraws ${name} but not its ${l} look, which moves use: add ${name}--${l}.png`,
            });
          }
        }
      }
    }
    for (const [name, image] of Object.entries(o.masks ?? {})) {
      const piece = pieces.get(name);
      if (!piece) {
        out.push({
          code: "outfit.piece",
          outfit: o.name,
          target: name,
          message: `${o.name}: masks name ${name}, which isn't a piece`,
        });
        continue;
      }
      checkImage(o.name, `${name}${TINT_SUFFIX}`, image, piece);
    }
    for (const [name, hex] of Object.entries(o.tints ?? {})) {
      if (!/^#?[0-9a-fA-F]{6}$/.test(hex)) {
        out.push({
          code: "outfit.tint",
          outfit: o.name,
          target: name,
          message: `${o.name}: tint ${hex} for ${name} isn't #rrggbb`,
        });
      }
      if (name === "*") continue;
      const piece = pieces.get(name);
      const masked = piece?.tint || (body.outfits ?? []).some((x) => x.masks?.[name]);
      if (!masked) {
        out.push({
          code: "outfit.tint",
          outfit: o.name,
          target: name,
          message: `${o.name} tints ${name}, which has no tint mask: add ${name}--tint.png (greyscale, white takes the full colour)`,
        });
      }
    }
    for (const d of o.dangles ?? []) {
      if (!dangles.has(d)) {
        out.push({
          code: "outfit.dangle",
          outfit: o.name,
          target: d,
          message: `${o.name} brings dangle ${d}, which the body doesn't have`,
        });
      }
    }
  }
  // Pieces only an outfit draws.
  for (const p of body.pieces) {
    if (p.outfit && !(body.outfits ?? []).some((o) => o.name === p.outfit)) {
      out.push({
        code: "outfit.piece",
        outfit: p.outfit,
        target: p.name,
        message: `${p.name} belongs to outfit ${p.outfit}, which doesn't exist`,
      });
    }
    if (p.tint) checkImage(p.outfit ?? "base", `${p.name}${TINT_SUFFIX}`, p.tint, p);
    if (p.outfit) checkImage(p.outfit, p.name, p.image);
  }
  return out;
}

// ── registering drawn parts ───────────────────────────────────────────────

export interface OutfitResult {
  body: BodyFile;
  /** One line per thing done or guessed. */
  notes: string[];
}

/**
 * Registers the parts drawn in `parts/<outfit>/` (body-relative paths → pixels) as an outfit:
 * `<piece>.png` redraws a piece, `<piece>--<look>.png` one of its looks, `<piece>--tint.png` a
 * tint mask; any other name is a new piece only the outfit draws, on the joint whose piece it
 * covers most (or `on[piece]`). Tints and dangles the outfit already had are kept.
 */
export function outfitFromParts(
  body: BodyFile,
  name: string,
  files: Map<string, Bitmap>,
  options: { on?: Record<string, string>; tints?: Record<string, string>; dangles?: string[] } = {},
  images: Map<string, Bitmap> = new Map(),
): OutfitResult {
  const notes: string[] = [];
  const prev = (body.outfits ?? []).find((o) => o.name === name);
  const outfit: BodyOutfit = { name, ...(prev?.notes ? { notes: prev.notes } : {}) };
  const looks: Record<string, string> = {};
  const masks: Record<string, string> = {};
  const pieces = body.pieces.filter((p) => p.outfit !== name);
  const byName = new Map(pieces.map((p) => [p.name, p]));
  const added: BodyPiece[] = [];
  const newMasks = new Map<string, string>();
  const boxes = new Map<string, Box | null>();
  const pieceBox = (p: BodyPiece) => {
    if (!boxes.has(p.name)) boxes.set(p.name, p.box ?? boxOf(images.get(p.image)));
    return boxes.get(p.name) ?? null;
  };
  const sorted = [...files.keys()].sort();
  for (const path of sorted) {
    const file = path.split("/").pop() ?? path;
    if (!file.toLowerCase().endsWith(".png")) continue;
    const stem = file.slice(0, -4);
    const { base: rawBase, look } = splitPartName(stem);
    const base = cleanName(rawBase.replace(/-/g, "_"));
    const lookName = look ? cleanName(look.replace(/-/g, "_")) : null;
    const piece = byName.get(base);
    if (lookName === "tint") {
      if (piece) masks[base] = path;
      else newMasks.set(base, path);
      continue;
    }
    if (piece) {
      looks[lookName ? `${base}--${lookName}` : base] = path;
      continue;
    }
    if (lookName) {
      notes.push(`${file}: no piece ${base} for look ${lookName}; skipped`);
      continue;
    }
    // A new piece: on the joint of the piece it covers most, drawn just above that piece.
    const img = files.get(path);
    const box = boxOf(img);
    let best: BodyPiece | undefined;
    let most = 0;
    if (box) {
      for (const p of pieces) {
        const b = pieceBox(p);
        const o = b ? overlap(box, b) : 0;
        if (o > most) {
          most = o;
          best = p;
        }
      }
    }
    const joint = options.on?.[base] ?? best?.joint ?? body.joints[0]?.name ?? "root";
    added.push({
      name: base,
      image: path,
      joint,
      outfit: name,
      ...(box ? { box } : {}),
    });
    notes.push(
      `${base}: new piece on ${joint}${options.on?.[base] ? "" : best ? ` (covers ${best.name} most)` : " (covers no piece; pass --on)"}`,
    );
    if (best) byName.set(`__above:${base}`, best);
  }
  // Insert new pieces above the piece they cover most.
  const next = [...pieces];
  for (const p of added) {
    const above = byName.get(`__above:${p.name}`);
    const i = above ? next.findIndex((x) => x.name === above.name) : -1;
    const mask = newMasks.get(p.name);
    const piece = mask ? { ...p, tint: mask } : p;
    if (i >= 0) next.splice(i + 1, 0, piece);
    else next.push(piece);
  }
  if (Object.keys(looks).length) outfit.looks = looks;
  if (Object.keys(masks).length) outfit.masks = masks;
  const tints = { ...(prev?.tints ?? {}), ...(options.tints ?? {}) };
  if (Object.keys(tints).length) outfit.tints = tints;
  const dangles = [...new Set([...(prev?.dangles ?? []), ...(options.dangles ?? [])])];
  if (dangles.length) outfit.dangles = dangles;
  const swaps = Object.keys(looks).length;
  notes.unshift(
    `${prev ? "updated" : "added"} outfit ${name}: ${swaps} picture${swaps === 1 ? "" : "s"}, ${added.length} new piece${added.length === 1 ? "" : "s"}, ${Object.keys(masks).length + newMasks.size} tint mask${Object.keys(masks).length + newMasks.size === 1 ? "" : "s"}`,
  );
  const outfits = [...(body.outfits ?? []).filter((o) => o.name !== name), outfit];
  return { body: { ...body, pieces: next, outfits }, notes };
}

// ── the guide the art agent draws over ────────────────────────────────────

export interface PartsGuide {
  image: Bitmap;
  /** Lines for the agent: canvas, where to save, the key to the colours, looks to draw. */
  text: string[];
}

/** Distinct, readable colours for the guide's key. */
function guideColor(i: number): [number, number, number] {
  const h = (i * 0.618034) % 1;
  const s = 0.65;
  const l = 0.55;
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

const hex = (c: readonly number[]) =>
  `#${c
    .slice(0, 3)
    .map((v) =>
      Math.round(v * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;

/**
 * The guide: a canvas-sized picture of where every piece sits (each piece filled with its own
 * colour, in place), or for a body with no parts yet, the template's stance as a stick figure.
 * The art agent draws on the same canvas, in place, so the parts fit without moving. Premultiplied, like
 * every raster target.
 */
export function partsGuide(
  body: BodyFile,
  built: BuiltBody,
  poser: Poser,
  images: Map<string, Bitmap>,
  moves: MoveFile[],
  outfit?: string,
): PartsGuide {
  const [cw, ch] = body.canvas ?? [1024, 1024];
  const img = blank(cw, ch);
  const text: string[] = [];
  const base = body.pieces.filter((p) => !p.outfit);
  text.push(
    `canvas ${cw}×${ch}, transparent; draw every part in place on this canvas (the guide shows where), one PNG per part`,
  );
  if (base.length === 0) {
    // Stick figure in the template's stance (bones as thick lines).
    const state = poser.stance();
    poser.apply(state);
    const rig = poser.rig;
    const thick = Math.max(3, Math.round(built.height * 0.03));
    rig.data.joints.forEach((j, i) => {
      if (j.parent < 0 || j.outfit) return;
      const a = built.toCanvas(rig.origin(j.parent));
      const b = built.toCanvas(rig.origin(i));
      const c = guideColor(i);
      line(img, a[0], a[1], b[0], b[1], [c[0], c[1], c[2], 1], thick);
    });
    text.push(
      `pose: the ${body.template} template's stance (the stick figure); keep each limb a separate part, overlapping at the joints`,
    );
    text.push(
      "name parts after body parts with a side: head, torso, pelvis, upper_arm_f, forearm_f, hand_f, thigh_f, shin_f, foot_f (and _b for the far side), weapon; hair, cape, tail become dangles",
    );
    text.push(
      "looks: hand_f--fist.png, hand_f--grip.png, head--shut.png beside the part they replace",
    );
    text.push(
      "save to .mosim/characters/<id>/parts/, then run the body job (or Auto-fit in Scene → Joints)",
    );
    return { image: img, text };
  }
  // Each piece's own pixels filled with its colour.
  const key: string[] = [];
  base.forEach((p, i) => {
    const src = images.get(p.image);
    if (!src || src.width !== cw || src.height !== ch) return;
    const c = guideColor(i);
    for (let k = 0; k < cw * ch; k++) {
      const a = (src.data[k * 4 + 3] ?? 0) / 255;
      if (a < 0.05) continue;
      const o = k * 4;
      const keep = 1 - a * 0.85;
      img.data[o] = Math.round((img.data[o] ?? 0) * keep + c[0] * 255 * a * 0.85);
      img.data[o + 1] = Math.round((img.data[o + 1] ?? 0) * keep + c[1] * 255 * a * 0.85);
      img.data[o + 2] = Math.round((img.data[o + 2] ?? 0) * keep + c[2] * 255 * a * 0.85);
      img.data[o + 3] = Math.round((img.data[o + 3] ?? 0) * keep + 255 * a * 0.85);
    }
    const box = p.box ?? opaqueBox(src);
    key.push(
      `${hex(c)} ${p.name} (on ${p.joint}${box ? `, box ${box.map(Math.round).join(",")}` : ""})`,
    );
  });
  text.push(
    "pose: the body's drawn pose (the parts as they are); match each piece's place and size exactly",
  );
  text.push(`key: ${key.join(" · ")}`);
  const used = looksUsed(body, built, moves);
  const looks = [...used].map(([p, ls]) => `${p}: ${[...ls].join(", ")}`);
  if (looks.length) text.push(`looks the moves use: ${looks.join(" · ")}`);
  if (outfit) {
    const dir = `parts/${outfit}/`;
    text.push(
      `outfit ${outfit}: save to .mosim/characters/<id>/${dir}, named after the piece it redraws (${base
        .slice(0, 3)
        .map((p) => `${p.name}.png`)
        .join(", ")}…); also <piece>--<look>.png for every look above on a piece you redraw`,
    );
    text.push(
      "new pieces (a cape, a plume) get their own name; a tint mask <piece>--tint.png is greyscale where the colour can change (white takes the full colour)",
    );
    text.push(`then: mosim anim outfit <id> ${outfit} (registers it and prints its checks)`);
  }
  const masks = bodyImages(body).filter((i) => i.includes("--tint"));
  if (masks.length) text.push(`tint masks already: ${masks.join(", ")}`);
  return { image: img, text };
}
