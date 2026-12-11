import type { Scene } from "@/generated/Scene";
import type { SceneComment } from "@/generated/SceneComment";
import type { SceneLook } from "@/generated/SceneLook";
import type { SceneMaster } from "@/generated/SceneMaster";
import type { SceneOutfit } from "@/generated/SceneOutfit";
import type { ScenePiece } from "@/generated/ScenePiece";
import type { ScenePlacement } from "@/generated/ScenePlacement";
import type { Job } from "../../shared/JobDialog";

export type { Scene, SceneComment, SceneMaster, SceneOutfit, ScenePiece };

/** A change to a piece or comment; a key set to `undefined` leaves the file. */
export type Change<T> = { [K in keyof T]?: T[K] | undefined };

/** Whether a piece has a picture and a place on the canvas. */
export function isPlaced(p: ScenePiece): p is ScenePiece & { image: string; x: number; y: number } {
  return p.image !== undefined && p.x !== undefined && p.y !== undefined;
}

const PLACEMENT = ["x", "y", "scale", "rotate", "flip"] as const;

function placementOf(p: ScenePiece): ScenePlacement | null {
  if (p.x === undefined || p.y === undefined) return null;
  const q: ScenePlacement = { x: p.x, y: p.y };
  return withChange(q, { scale: p.scale, rotate: p.rotate, flip: p.flip });
}

function samePlacement(a: ScenePiece, b: ScenePiece): boolean {
  return PLACEMENT.every((k) => a[k] === b[k]);
}

/**
 * The scene as one master's canvas shows it: the same pieces, each where that master's arrangement
 * puts it (or where it sits on the main canvas when the arrangement doesn't list it). `null` is
 * the main canvas.
 */
export function canvasView(scene: Scene, canvas: string | null): Scene {
  const m = canvas === null ? undefined : scene.masters?.find((x) => x.name === canvas);
  if (!m?.pieces) return scene;
  const at = m.pieces;
  return {
    ...scene,
    pieces: scene.pieces.map((p) => {
      const q = at[p.name];
      return q
        ? withChange(p, { x: q.x, y: q.y, scale: q.scale, rotate: q.rotate, flip: q.flip })
        : p;
    }),
  };
}

/**
 * Runs an edit made on a master's canvas: pieces, order, pictures, hiding and locking change for
 * every canvas; where a piece moved goes into that master's arrangement only. New pieces start on
 * the main canvas where they were put.
 */
export function editOnCanvas(scene: Scene, canvas: string | null, fn: (s: Scene) => Scene): Scene {
  const m = canvas === null ? undefined : scene.masters?.find((x) => x.name === canvas);
  if (!m) return fn(scene);
  const view = canvasView(scene, canvas);
  const next = fn(view);
  if (next === view) return scene;
  const main = new Map(scene.pieces.map((p) => [p.name, p]));
  const shown = new Map(view.pieces.map((p) => [p.name, p]));
  const at: Record<string, ScenePlacement> = {};
  for (const p of next.pieces) {
    const before = shown.get(p.name);
    const was = m.pieces?.[p.name];
    if (before && !samePlacement(before, p)) {
      const q = placementOf(p);
      if (q) at[p.name] = q;
    } else if (was) at[p.name] = was;
  }
  const pieces = next.pieces.map((p) => {
    const old = main.get(p.name);
    if (!old) return p;
    return withChange(p, {
      x: old.x,
      y: old.y,
      scale: old.scale,
      rotate: old.rotate,
      flip: old.flip,
    });
  });
  const masters = (next.masters ?? []).map((x) =>
    x.name === m.name ? withChange(x, { pieces: Object.keys(at).length ? at : undefined }) : x,
  );
  return { ...next, pieces, masters };
}

/**
 * The scene as it looks in an outfit (`null`: without one): the outfit's own pieces join, and
 * pieces it redraws show its picture where it puts them. `drawn` are looks the body has from
 * drawn parts (piece → full-canvas picture) the scene doesn't hold yet; they show over the whole
 * `canvas`. Pieces of other outfits are left out.
 */
export function outfitView(
  scene: Scene,
  outfit: string | null,
  drawn: Record<string, string> = {},
  canvas: [number, number] = [1024, 1024],
): Scene {
  const looks = scene.outfits?.find((o) => o.name === outfit)?.looks ?? {};
  const pieces = scene.pieces.filter((p) => !p.outfit || p.outfit === outfit);
  if (outfit === null && pieces.length === scene.pieces.length) return scene;
  return {
    ...scene,
    pieces: pieces.map((p) => {
      if (p.outfit) return p;
      const fromParts = drawn[p.name];
      const l: SceneLook | undefined =
        looks[p.name] ??
        (fromParts ? { image: fromParts, x: canvas[0] / 2, y: canvas[1] / 2 } : undefined);
      if (!l) return p;
      return withChange(p, {
        image: l.image,
        previous: undefined,
        x: l.x,
        y: l.y,
        scale: l.scale,
        rotate: l.rotate,
        flip: l.flip,
      });
    }),
  };
}

/**
 * Runs an edit made in an outfit (`null`: without one). A piece the outfit redraws, or that
 * gets a new picture or place while it is worn, keeps that in the outfit's look (the base stays
 * as it was); new pieces belong to the outfit; order, hiding and locking change for every
 * outfit. Pieces the view left out keep their place after the piece before them.
 */
export function editInOutfit(
  scene: Scene,
  outfit: string | null,
  fn: (s: Scene) => Scene,
  drawn: Record<string, string> = {},
  canvas: [number, number] = [1024, 1024],
): Scene {
  const view = outfitView(scene, outfit, drawn, canvas);
  const next = fn(view);
  if (next === view) return scene;
  if (view === scene) return next;
  const main = new Map(scene.pieces.map((p) => [p.name, p]));
  const shown = new Map(view.pieces.map((p) => [p.name, p]));
  const had = next.outfits?.find((o) => o.name === outfit);
  const looks: Record<string, SceneLook> = {};
  for (const [k, l] of Object.entries(had?.looks ?? {})) if (l) looks[k] = l;
  const pieces = next.pieces.map((p) => {
    const old = main.get(p.name);
    if (!old) return outfit && !p.outfit ? { ...p, outfit } : p;
    const before = shown.get(p.name);
    if (outfit === null || old.outfit || !before) return p;
    if (isPlaced(p) && (p.image !== before.image || !samePlacement(p, before) || looks[p.name])) {
      looks[p.name] = withChange<SceneLook>(
        { image: p.image, x: p.x, y: p.y },
        { scale: p.scale, rotate: p.rotate, flip: p.flip },
      );
    }
    return withChange(p, {
      image: old.image,
      previous: old.previous,
      x: old.x,
      y: old.y,
      scale: old.scale,
      rotate: old.rotate,
      flip: old.flip,
    });
  });
  const out = [...pieces];
  let after: string | null = null;
  for (const p of scene.pieces) {
    if (!shown.has(p.name)) {
      const at = after === null ? 0 : out.findIndex((q) => q.name === after) + 1;
      out.splice(at, 0, p);
    }
    if (out.some((q) => q.name === p.name)) after = p.name;
  }
  for (const k of Object.keys(looks)) if (!out.some((p) => p.name === k)) delete looks[k];
  let outfits = next.outfits;
  if (outfit !== null && (had || Object.keys(looks).length)) {
    const entry = withChange<SceneOutfit>(had ?? { name: outfit }, {
      looks: Object.keys(looks).length ? looks : undefined,
    });
    outfits = had
      ? (next.outfits ?? []).map((o) => (o.name === outfit ? entry : o))
      : [...(next.outfits ?? []), entry];
  }
  return withChange({ ...next, pieces: out }, { outfits });
}

/** A piece's box on the canvas from its picture's size: centre, size and turn. */
export function pieceRect(p: ScenePiece, natural: [number, number]) {
  const s = p.scale ?? 1;
  return {
    x: p.x ?? 0,
    y: p.y ?? 0,
    w: natural[0] * s,
    h: natural[1] * s,
    rotate: p.rotate ?? 0,
    flip: p.flip ?? false,
  };
}

/** Where canvas point (`px`, `py`) falls in a turned box (0..1 inside, beyond outside). */
export function localPoint(
  r: ReturnType<typeof pieceRect>,
  px: number,
  py: number,
): { u: number; v: number } {
  const a = (-r.rotate * Math.PI) / 180;
  const dx = px - r.x;
  const dy = py - r.y;
  let lx = dx * Math.cos(a) - dy * Math.sin(a);
  const ly = dx * Math.sin(a) + dy * Math.cos(a);
  if (r.flip) lx = -lx;
  return { u: lx / r.w + 0.5, v: ly / r.h + 0.5 };
}

/** Whether canvas point (`px`, `py`) is inside a turned box, and where in the box (0..1). */
export function inRect(
  r: ReturnType<typeof pieceRect>,
  px: number,
  py: number,
): { u: number; v: number } | null {
  const { u, v } = localPoint(r, px, py);
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? { u, v } : null;
}

/** The canvas offset of a point `lx`, `ly` canvas pixels from a box's centre, before its flip and turn. */
export function boxOffset(r: { rotate: number; flip: boolean }, lx: number, ly: number): Pt {
  const a = (r.rotate * Math.PI) / 180;
  const x = r.flip ? -lx : lx;
  return [x * Math.cos(a) - ly * Math.sin(a), x * Math.sin(a) + ly * Math.cos(a)];
}

type Pt = [number, number];

/** A turn kept in -180..180, to a tenth of a degree. */
export function normalTurn(deg: number): number {
  return Math.round((((((deg + 180) % 360) + 360) % 360) - 180) * 10) / 10;
}

/** Upside down: a mirror turned half round (the file has only a left-right flip). */
export function flippedUpsideDown(p: ScenePiece): Change<ScenePiece> {
  const rotate = normalTurn((p.rotate ?? 0) + 180);
  return { flip: p.flip ? undefined : true, rotate: rotate || undefined };
}

export function updatePiece(scene: Scene, name: string, change: Change<ScenePiece>): Scene {
  return {
    ...scene,
    pieces: scene.pieces.map((p) => (p.name === name ? withChange(p, change) : p)),
  };
}

/** Applies a change, dropping keys set to `undefined` (the file leaves them out). */
export function withChange<T extends object>(p: T, change: Change<T>): T {
  const next: Record<string, unknown> = { ...p, ...change };
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  return next as T;
}

/** Moves a piece to `to` in back-to-front order. */
export function reorder(scene: Scene, name: string, to: number): Scene {
  const from = scene.pieces.findIndex((p) => p.name === name);
  if (from < 0) return scene;
  const pieces = [...scene.pieces];
  const [p] = pieces.splice(from, 1);
  if (!p) return scene;
  pieces.splice(Math.max(0, Math.min(pieces.length, to)), 0, p);
  return { ...scene, pieces };
}

/**
 * Copies of the named pieces, each just in front of its original, named `<name>_copy` (then
 * `_copy_2`…, not in `taken`, which defaults to the scene's own names). `joint` gives a piece's
 * joint when the scene doesn't set it, so the copy moves with the same one. Returns the scene and
 * the copies' names.
 */
export function duplicatePieces(
  scene: Scene,
  names: string[],
  joint: (name: string) => string | undefined = () => undefined,
  taken: string[] = scene.pieces.map((p) => p.name),
): { scene: Scene; added: string[] } {
  taken = [...taken];
  const added: string[] = [];
  const pieces: ScenePiece[] = [];
  for (const p of scene.pieces) {
    pieces.push(p);
    if (!names.includes(p.name)) continue;
    const name = partName(`${p.name}_copy`, taken);
    taken.push(name);
    added.push(name);
    pieces.push(withChange({ ...p, name }, { joint: p.joint ?? joint(p.name) }));
  }
  return { scene: { ...scene, pieces }, added };
}

/**
 * Renames a piece everywhere the scene names it: the piece, each master's arrangement, each
 * outfit's look and the comments on it. `joint` keeps the joint it moved with (the rig guesses
 * from the name when the scene doesn't set it).
 */
export function renamePiece(scene: Scene, from: string, to: string, joint?: string): Scene {
  const key = <T>(m: Partial<Record<string, T>> | undefined) =>
    m && from in m
      ? Object.fromEntries(Object.entries(m).map(([k, v]) => [k === from ? to : k, v]))
      : m;
  return withChange(
    {
      ...scene,
      pieces: scene.pieces.map((p) =>
        p.name === from ? withChange({ ...p, name: to }, { joint: p.joint ?? joint }) : p,
      ),
      comments: scene.comments.map((c) => (c.piece === from ? { ...c, piece: to } : c)),
    },
    {
      masters: scene.masters?.map((m) => withChange(m, { pieces: key(m.pieces) })),
      outfits: scene.outfits?.map((o) => withChange(o, { looks: key(o.looks) })),
    },
  );
}

/** One step toward the front (+1) or the back (-1). */
export function step(scene: Scene, name: string, by: 1 | -1): Scene {
  const at = scene.pieces.findIndex((p) => p.name === name);
  return at < 0 ? scene : reorder(scene, name, at + by);
}

/**
 * The pieces under a box drawn on the canvas (a 0×0 box is a spot), front first: what a comment
 * there is about. Each piece counts by its turned box; hidden pieces don't count.
 */
export function piecesIn(
  scene: Scene,
  natural: Record<string, [number, number]>,
  box: { x: number; y: number; w: number; h: number },
  max = 4,
): string[] {
  const out: string[] = [];
  for (const p of [...scene.pieces].reverse()) {
    if (!isPlaced(p) || p.hidden) continue;
    const n = natural[p.image];
    if (!n) continue;
    const r = pieceRect(p, n);
    const corners = [
      [-0.5, -0.5],
      [0.5, -0.5],
      [0.5, 0.5],
      [-0.5, 0.5],
    ].map(([u = 0, v = 0]) => boxOffset(r, u * r.w, v * r.h));
    const xs = corners.map((c) => r.x + c[0]);
    const ys = corners.map((c) => r.y + c[1]);
    const hit =
      Math.min(...xs) <= box.x + box.w &&
      box.x <= Math.max(...xs) &&
      Math.min(...ys) <= box.y + box.h &&
      box.y <= Math.max(...ys);
    // A spot needs to be on the piece itself, not only its bounds.
    if (hit && (box.w > 0 || box.h > 0 || inRect(r, box.x, box.y))) out.push(p.name);
    if (out.length >= max) break;
  }
  return out;
}

export function openComments(scene: Scene): SceneComment[] {
  return scene.comments.filter((c) => c.done !== true);
}

// ── agent ─────────────────────────────────────────────────────────────────

/**
 * The job that builds a character's scene from its master, or fixes what the user marked: the
 * open comments (all, or those on `pieces`) become the agent's list.
 */
export function sceneJob(
  id: string,
  scene: Scene | null,
  pieces: string[] = [],
  outfit: string | null = null,
): Job {
  const base = {
    section: "animation",
    job: "scene",
    targets: [`character:${id}`],
    attachments: [`.mosim/characters/${id}/scene.json`],
  };
  if (!scene || scene.pieces.length === 0) {
    return {
      ...base,
      title: `Build ${id}'s scene`,
      task: `Build the scene for character \`${id}\`: the master first if there is none, then plan the pieces over it, get them drawn from crops, place them, check the stack and the hidden areas, and leave it for me to review in the Scene tab.`,
      attachments: [],
    };
  }
  const only = new Set(pieces);
  const asked = openComments(scene).filter(
    (c) => only.size === 0 || (c.piece !== undefined && only.has(c.piece)),
  );
  const lines = asked.map((c) => {
    const on = c.piece
      ? ` on ${c.piece}`
      : c.at
        ? ` at ${Math.round(c.at[0])},${Math.round(c.at[1])}`
        : "";
    return `- ${c.id}${on}: ${c.text}`;
  });
  const what =
    pieces.length > 0 && lines.length === 0
      ? `Redraw ${pieces.map((p) => `\`${p}\``).join(", ")} in \`${id}\`'s scene${outfit ? ` as the \`${outfit}\` outfit wears it (its look in \`outfits\`; the base stays)` : ""}.`
      : `Fix what I marked in \`${id}\`'s scene (\`mosim anim scene ${id}\`), then mark each comment done with what changed:`;
  return {
    ...base,
    title: pieces.length === 1 ? `Redraw ${pieces[0]}` : `Fix ${id}'s scene`,
    task: [what, ...lines].join("\n"),
  };
}

/** Asks the agent for another master to animate from, with its own canvas in the Scene tab. */
export function masterJob(id: string, what: string): Job {
  return {
    section: "animation",
    job: "scene",
    title: `New master for ${id}`,
    targets: [`character:${id}`],
    attachments: [`.mosim/characters/${id}/scene.json`],
    task: `Make another master for character \`${id}\`: ${what.trim() || "a pose or angle its moves need"}. Draw it in the main master's style, add it with \`mosim anim master ${id} add <name> <file> --note "…"\`, then arrange the scene's pieces over it (its \`pieces\` in \`scene.json\`) so I can see that pose in the Scene tab.`,
  };
}

/** A piece name `scene.json` accepts (lowercase snake_case) from what was typed, not yet taken. */
export function partName(typed: string, taken: Iterable<string>): string {
  const base =
    typed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "") || "part";
  const names = new Set(taken);
  if (!names.has(base)) return base;
  for (let n = 2; ; n++) if (!names.has(`${base}_${n}`)) return `${base}_${n}`;
}

/** The box around a picture's visible pixels (alpha above 8), or null when nothing is left. */
export function alphaBounds(img: {
  width: number;
  height: number;
  data: ArrayLike<number>;
}): { x: number; y: number; w: number; h: number } | null {
  let x0 = img.width;
  let y0 = img.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if ((img.data[(y * img.width + x) * 4 + 3] ?? 0) <= 8) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
