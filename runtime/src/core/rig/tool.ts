/**
 * What `mosim show move:…` and `mosim anim pose|lint|bake` need from the player (doc 19, Agent), on a character
 * already read into memory: pictures, poses, bakes, and the baked facts the Rust move checks
 * judge. The node entry (`src/anim/main.ts`) reads the files; the core runs it.
 */

import type { Region } from "./atlas";
import { type BodyFile, type BuiltBody, buildBody, type Template } from "./body";
import { fitIssues } from "./check";
import type { ResolveRegion } from "./draw";
import type { Pt } from "./geom";
import { extremeFrames, motionOf } from "./graph";
import { type MoveMeasure, measureClip, movedJoints } from "./measure";
import { type BakedMove, bakeMove, goalsOf, type MoveFile, type Spacing } from "./move";
import { outfitIssues, partsGuide } from "./outfit";
import type { Bitmap } from "./raster";
import { contactSheet, framePictures, imageBoxRegion, posePicture, type SheetCell } from "./sheet";
import { type ShippedRig, shipRig } from "./shipped";
import { type Goals, Poser, type PoseState } from "./solve";
import { fromSpineJson } from "./spine-json";

/**
 * One finding of the animation checks. The move checks are judged in Rust (`rig::lint`); these
 * are the ones that need the player: test poses, outfits, profile targets.
 */
export interface AnimIssue {
  code: `anim.${string}` | `fit.${string}` | `outfit.${string}`;
  severity: "error" | "warning" | "info";
  /** The move it is about (none for body issues). */
  move?: string;
  /** Written frame (as in the file). */
  frame?: number;
  /** Joint, handle or piece name. */
  target?: string;
  message: string;
}

export interface CharacterInput {
  id: string;
  body: BodyFile;
  template: Template;
  /** Moves by name (the file's own `name` is overwritten). */
  moves: MoveFile[];
  /** Images by body-relative path (`parts/torso.png`). */
  images: Map<string, Bitmap>;
}

export interface Character {
  input: CharacterInput;
  built: BuiltBody;
  poser: Poser;
  resolve: ResolveRegion;
  pages: Map<string, Bitmap>;
}

export function loadCharacter(input: CharacterInput): Character {
  const built = buildBody(input.body);
  const poser = new Poser(built, input.template);
  const regions = new Map<string, Region>();
  for (const [name, img] of input.images) regions.set(name, imageBoxRegion(name, img));
  return { input, built, poser, resolve: (img) => regions.get(img), pages: input.images };
}

export function findMove(c: Character, name: string): MoveFile {
  const move = c.input.moves.find((m) => m.name === name);
  if (!move) {
    const names = c.input.moves.map((m) => m.name).join(", ") || "none yet";
    throw new Error(`no move "${name}" (moves: ${names})`);
  }
  return move;
}

// ── render ────────────────────────────────────────────────────────────────

export type RenderMode = { poses: true } | { frames: [number, number] } | { sheet: true };

export interface RenderResult {
  image: Bitmap;
  /** One line per cell, in reading order. */
  cells: string[];
  /** Solver notes per pose ("hand.r out of reach by 12 px"). */
  notes: string[];
}

/** Frames of the baked move (feel applied) for a written frame range. */
function bakedFrame(baked: BakedMove, move: MoveFile, written: number): number {
  const scale = baked.frames / Math.max(1, move.length);
  return Math.max(0, Math.min(baked.frames, Math.round(written * scale)));
}

export function renderMove(
  c: Character,
  name: string,
  mode: RenderMode,
  options: { silhouette?: boolean; cell?: number; xray?: boolean } = {},
): RenderResult {
  const move = findMove(c, name);
  const baked = bakeMove(c.poser, move);
  const notes: string[] = [];
  for (const [i, list] of baked.notes) {
    for (const n of list) notes.push(`pose at ${move.poses[i]?.at ?? i}: ${n}`);
  }
  const cells: SheetCell[] = [];
  const labels: string[] = [];
  const arcs = new Map<string, Pt[]>();
  for (const h of c.poser.handles) {
    if (h.body) continue;
    const pts = baked.arcs.get(h.name) ?? [];
    const first = pts[0];
    const moves = pts.some((p) => first && Math.hypot(p[0] - first[0], p[1] - first[1]) > 2);
    if (moves) arcs.set(h.name, pts);
  }
  // A move with fewer than three poses (keyed or imported) shows its extremes instead.
  const few = "poses" in mode && baked.poses.length < 3;
  if ("poses" in mode && !few) {
    let prev: SheetCell["main"] | undefined;
    for (const p of baked.poses) {
      const main = posePicture(c.poser, p.state, c.resolve);
      cells.push({ main, ...(prev ? { ghost: prev } : {}), arcs });
      const goals = Object.keys(goalsOf(p.pose));
      labels.push(
        `pose ${labels.length + 1}: ${p.pose.role ?? "pose"} at ${p.pose.at}${p.pose.spacing ? ` (${typeof p.pose.spacing === "string" ? p.pose.spacing : "curve"})` : ""}${goals.length ? ` · ${goals.join(", ")}` : ""}`,
      );
      prev = main;
    }
  } else {
    let frames: number[];
    if ("frames" in mode) {
      const [a, b] = mode.frames;
      const lo = Math.max(0, Math.min(a, b));
      const hi = Math.min(move.length, Math.max(a, b));
      frames = [];
      for (let f = lo; f <= hi && frames.length < 36; f++) frames.push(f);
    } else if (few) {
      const scale = baked.frames / Math.max(1, move.length);
      frames = extremeFrames(motionOf(c, name)).map((f) => Math.round(f / scale));
    } else {
      const count = Math.min(12, move.length + 1);
      frames = Array.from({ length: count }, (_, i) =>
        Math.round((i * move.length) / Math.max(1, count - 1)),
      );
    }
    const at = frames.map((f) => bakedFrame(baked, move, f));
    const pics = framePictures(c.built, c.poser, baked, at, c.resolve);
    let prev: SheetCell["main"] | undefined;
    frames.forEach((f, i) => {
      const main = pics.get(at[i] ?? 0);
      if (!main) return;
      cells.push({ main, ...(prev ? { ghost: prev } : {}), arcs });
      const pose = move.poses.find((p) => p.at === f);
      labels.push(`frame ${f}${pose ? ` · ${pose.role ?? "pose"}` : few ? " · extreme" : ""}`);
      prev = main;
    });
  }
  const image = contactSheet(cells, {
    pages: c.pages,
    ...(options.cell ? { cell: options.cell } : {}),
    ...(options.silhouette ? { silhouette: true } : {}),
    ...(options.xray ? { xray: true } : {}),
  });
  return { image, cells: labels, notes };
}

/** Solves goals on the stance (or a move's pose) and renders it, without writing anything. */
export function renderPose(
  c: Character,
  goals: Goals,
  from?: { move: string; frame?: number },
): RenderResult {
  let start: PoseState = c.poser.stance();
  if (from) {
    const move = findMove(c, from.move);
    const baked = bakeMove(c.poser, move);
    const frame = from.frame ?? 0;
    const p = [...baked.poses].reverse().find((x) => x.pose.at <= frame) ?? baked.poses[0];
    if (p) start = p.state;
  }
  const before = posePicture(c.poser, start, c.resolve);
  const state = c.poser.solve(goals, start);
  const main = posePicture(c.poser, state, c.resolve);
  const image = contactSheet([{ main: before }, { main, ghost: before }], { pages: c.pages });
  const at = [...state.at].map(([h, p]) => `${h} ${Math.round(p[0])},${Math.round(p[1])}`);
  return {
    image,
    cells: ["before", `after · ${at.join(" · ")}`],
    notes: state.notes,
  };
}

// ── lint ──────────────────────────────────────────────────────────────────

/** What the player decided for one move, for the Rust move checks (`rig::lint`). */
export interface MoveFacts {
  name: string;
  /** Why the bake threw (nothing else is filled then). */
  error?: string;
  frames?: number;
  /** Solver notes by pose index in the file. */
  notes?: [number, string[]][];
  /** Key poses after feel timing: frame, spacing, pinned handles. */
  poses?: { at: number; spacing?: Spacing; pins: Record<string, Pt> }[];
  /** Handle → world position per frame. */
  arcs?: Record<string, Pt[]>;
  /** Joint indices the bake changes. */
  moved?: number[];
}

export interface LintFacts {
  /** Findings that need posing: test poses and joints on their art (`fitIssues`), outfits. */
  body: AnimIssue[];
  built: {
    height: number;
    joints: string[];
    pieces: string[];
    shapes: string[];
    paths: string[];
    follows: string[];
    handles: { name: string; chain: boolean }[];
  };
  moves: MoveFacts[];
}

/**
 * The body's posed checks and every move (or one move) baked, for the Rust move checks
 * (`rig::lint`), which judge them against the files.
 */
export function lintFacts(c: Character, only?: string): LintFacts {
  const body: AnimIssue[] = [];
  if (!only) {
    for (const f of fitIssues(c.input.body, c.built, c.poser, c.input.template, c.pages)) {
      body.push({ code: f.code, severity: "warning", target: f.target, message: f.message });
    }
    for (const f of outfitIssues(c.input.body, c.built, c.pages, c.input.moves)) {
      body.push({
        code: f.code,
        severity: "warning",
        target: f.target ?? f.outfit,
        message: f.message,
      });
    }
  }
  const rig = c.built.rig;
  const moves: MoveFacts[] = [];
  for (const move of c.input.moves) {
    if (only && move.name !== only) continue;
    try {
      const baked = bakeMove(c.poser, move);
      moves.push({
        name: move.name,
        frames: baked.frames,
        notes: [...baked.notes],
        poses: baked.poses.map((p) => ({
          at: p.at,
          ...(p.pose.spacing ? { spacing: p.pose.spacing } : {}),
          pins: Object.fromEntries(p.state.pins),
        })),
        arcs: Object.fromEntries(baked.arcs),
        moved: [...movedJoints(baked.clip)],
      });
    } catch (e) {
      moves.push({ name: move.name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return {
    body,
    built: {
      height: c.built.height,
      joints: rig.joints.map((j) => j.name),
      pieces: rig.pieces.map((p) => p.name),
      shapes: [...c.built.shapes.keys()],
      paths: (rig.paths ?? []).map((p) => p.name),
      follows: rig.follows.map((f) => f.name),
      handles: c.poser.handles.map((h) => ({ name: h.name, chain: h.chain.length > 0 })),
    },
    moves,
  };
}

// ── measure ───────────────────────────────────────────────────────────────

/** A reference rig's move (Spine JSON, study only), measured from its keys. */
export function measureReference(json: unknown, rigName: string, move: string): MoveMeasure {
  const rig = fromSpineJson(json as never, rigName);
  const clip = rig.clip(move);
  if (!clip) {
    const near = rig.clipNames.filter((n) => n.includes(move)).slice(0, 8);
    throw new Error(
      `reference ${rigName} has no move "${move}"${near.length ? ` (try ${near.join(", ")})` : ""}`,
    );
  }
  return measureClip(clip, rig.fps);
}

// ── parts ─────────────────────────────────────────────────────────────────

/** The guide picture and text the art agent draws parts (or an outfit) from. */
export function characterPartsGuide(c: Character, outfit?: string): RenderResult {
  const g = partsGuide(c.input.body, c.built, c.poser, c.pages, c.input.moves, outfit);
  return { image: g.image, cells: g.text, notes: [] };
}

// ── bake ──────────────────────────────────────────────────────────────────

export interface BakeResult {
  rig: Omit<ShippedRig, "atlas"> & { atlas: Omit<ShippedRig["atlas"], "image"> };
  /** Pictures the rig draws, for the page the Rust builder packs (`rig::atlas`). */
  images: string[];
  /** Moves that failed to bake, with why. */
  failed: { move: string; error: string }[];
}

/**
 * The shipped rig: every move baked into reduced keys. The Rust builder packs the page and
 * replaces `atlas` (`anim_tool::bake`); here each picture's opaque box is stacked in a column, so
 * the rig also loads where no page is packed (tests).
 */
export function bakeCharacter(c: Character): BakeResult {
  const failed: BakeResult["failed"] = [];
  const moves: Parameters<typeof shipRig>[2] = [];
  for (const move of c.input.moves) {
    try {
      const baked = bakeMove(c.poser, move);
      moves.push({
        name: move.name,
        clip: baked.clip,
        kind: move.kind,
        fps: baked.fps,
        dangleWeight: baked.dangleWeight,
        ...(move.additive ? { additive: true } : {}),
      });
    } catch (e) {
      failed.push({ move: move.name, error: e instanceof Error ? e.message : String(e) });
    }
  }
  const images = c.built.images.filter((name) => c.input.images.has(name));
  const regions: Record<string, number[]> = {};
  let width = 1;
  let height = 0;
  for (const name of images) {
    const img = c.input.images.get(name);
    if (!img) continue;
    const r = imageBoxRegion(name, img);
    regions[name] = [0, height, r.w, r.h, r.offX, r.offY, r.origW, r.origH];
    height += r.h;
    width = Math.max(width, r.w);
  }
  const shipped = shipRig(c.input.id, c.built, moves, {
    width,
    height: Math.max(1, height),
    image: "",
    regions,
  });
  const { image: _image, ...atlasInfo } = shipped.atlas;
  return { rig: { ...shipped, atlas: atlasInfo }, images, failed };
}
