import type { BodyFile } from "@mosim/runtime/rig";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { boxIn, Commentable, placeWords, type Surface, whereOn } from "@/comments";
import { setRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { topics, useAnim, useProjectId } from "@/data/project";
import { useTopic } from "@/data/topics";
import { runJob } from "@/dock/ask";
import type { AnimState } from "@/generated/AnimState";
import type { FileVersions } from "@/generated/FileVersions";
import type { SceneMaster } from "@/generated/SceneMaster";
import {
  Button,
  ContextMenu,
  confirmDelete,
  EmptyState,
  IconButton,
  Input,
  Menu,
  type MenuItem,
  NumberField,
  SearchInput,
  Select,
  Skeleton,
  VirtualList,
} from "@/kit";
import {
  Copy,
  Eye,
  EyeOff,
  LassoIcon,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCw,
  Sparkles,
  Trash2,
  X,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { useUndoKeys } from "@/lib/history";
import { loadImage } from "@/lib/image";
import { cn } from "@/lib/utils";
import {
  BACKDROPS,
  type Backdrop,
  type CanvasHandle,
  CanvasViewport,
  typing,
} from "../../shared/canvas/CanvasViewport";
import { useDraft, usePending } from "../drafts";
import { useWornOutfit } from "../outfits/worn";
import { useBodyDraft } from "../rig/useBody";
import { SceneInspector } from "./SceneInspector";
import {
  type BrushSettings,
  type BrushTool,
  isBrush,
  MAX_BRUSH,
  type PaintTool as Mode,
  type PaintControl,
  ScenePaint,
} from "./ScenePaint";
import { SceneTools, ToolPalette } from "./SceneTools";
import {
  type Change,
  canvasView,
  duplicatePieces,
  editInOutfit,
  editOnCanvas,
  flippedUpsideDown,
  inRect,
  isPlaced,
  masterJob,
  normalTurn,
  outfitView,
  partName,
  pieceRect,
  piecesIn,
  renamePiece,
  reorder,
  type Scene,
  type ScenePiece,
  sceneJob,
  step,
  updatePiece,
  withChange,
} from "./scene";

type Reference = "grey" | "colour" | "off";

/** Brush settings and colours, kept while Mosim is open. */
const paintKept: {
  brushes: Record<BrushTool, BrushSettings>;
  color: string;
  swatches: string[];
} = {
  brushes: {
    draw: { size: 12, hardness: 80, opacity: 100 },
    erase: { size: 24, hardness: 80, opacity: 100 },
    restore: { size: 24, hardness: 80, opacity: 100 },
  },
  color: "#1a1a1a",
  // A starting set of paint colours (picture data, not interface colours).
  swatches: [
    "#1a1a1a",
    "#ffffff",
    "#7a7a7a",
    "#c8443a",
    "#e08a3c",
    "#e8c547",
    "#5aa05a",
    "#3f7fc4",
    "#7b5cc4",
    "#c45c9a",
    "#8a5a3c",
    "#f2c9a0",
  ],
};
type Pt = [number, number];

/** A downscaled alpha map of a piece's picture, to pick pieces by what is drawn. */
interface HitMap {
  w: number;
  h: number;
  alpha: Uint8ClampedArray;
}

/**
 * Picture sizes and hit maps by picture URL (it carries the file's version), kept across visits:
 * opening the Scene again doesn't load and measure every piece again, and a redrawn picture gets
 * fresh ones.
 */
const sizes = new Map<string, Pt>();
const hitMaps = new Map<string, HitMap | null>();
/** A picture URL without its version → the URL its hit map was made from (older ones go). */
const hitLatest = new Map<string, string>();

function unversioned(src: string): string {
  const u = new URL(src);
  u.searchParams.delete("v");
  return u.href;
}

const float = "rounded-[var(--radius-card)] border border-line-2 bg-surface p-1 shadow-float";

/**
 * A rigged character's scene (doc 19, Parts): its pieces over the master painting. The agent
 * builds it; here the user moves, sizes, turns, mirrors, orders, hides and locks pieces, and cuts,
 * crops, draws on and erases a piece's picture right where it sits (the tools are in the
 * inspector). Every edit is saved to `scene.json` and reaches the rig.
 */
export function SceneTab({ id }: { id: string }) {
  const anim = useAnim(id);
  if (!anim) return <Skeleton lines={6} className="p-8" />;
  if (anim.sceneError) {
    return (
      <EmptyState art="brush" title="scene.json can't be read">
        {anim.sceneError}. Fix the file, or ask the agent to fix it.
      </EmptyState>
    );
  }
  if (!anim.scene) {
    return (
      <EmptyState
        art="figure"
        title="No scene yet"
        action={
          <Button variant="iris" icon={Sparkles} onClick={() => void runJob(sceneJob(id, null))}>
            Build the scene
          </Button>
        }
      >
        The agent plans the character's pieces over its master painting, gets each one drawn whole
        and places it here. Then you arrange and touch them up.
      </EmptyState>
    );
  }
  return <SceneEditor key={id} id={id} anim={anim} scene={anim.scene} />;
}

function SceneEditor({ id, anim, scene: server }: { id: string; anim: AnimState; scene: Scene }) {
  const project = useProjectId();
  const dir = `.mosim/characters/${id}`;
  const url = useCallback(
    (rel: string) => (project ? fileUrl(project, `${dir}/${rel}`) : ""),
    [project, dir],
  );

  // ── document, history and saving (written on Save) ─────────────────────
  const write = useCallback(
    async (scene: Scene) => {
      if (project) await rpc("anim.scene.save", { project, id, scene });
    },
    [project, id],
  );
  const h = useDraft<Scene>(`${project}/${id}/scene`, server, write);
  const doc = h.present;
  /** The canvas size: the scene's own, else the body's (the user can change it). */
  const size: Pt = doc.canvas ?? (anim.body as BodyFile | null)?.canvas ?? [1024, 1024];
  const present = useRef(doc);
  present.current = doc;
  /** The master canvas shown: `null` is the main one, which the rig uses. */
  const [canvasName, setCanvasName] = useState<string | null>(null);
  const master = canvasName === null ? undefined : doc.masters?.find((m) => m.name === canvasName);
  const onCanvas = master ? master.name : null;
  /** The joints, from the body's draft (a joint dragged here is saved with the rest). */
  const bodyDraft = useBodyDraft(id);
  const body = bodyDraft.present;
  /** Every outfit: the scene's, then ones the body has from drawn parts. */
  const outfits = useMemo(
    () => [
      ...new Set([
        ...(doc.outfits ?? []).map((o) => o.name),
        ...(body?.outfits ?? []).map((o) => o.name),
      ]),
    ],
    [doc.outfits, body?.outfits],
  );
  /** The outfit worn here and in Animate (`null`: the base look). */
  const [worn, setWorn] = useWornOutfit(id);
  const outfit = worn && outfits.includes(worn) ? worn : null;
  /** The worn outfit's looks from drawn parts the scene doesn't hold yet. */
  const drawn = useMemo(() => {
    const out: Record<string, string> = {};
    const looks = body?.outfits?.find((o) => o.name === outfit)?.looks ?? {};
    for (const [k, v] of Object.entries(looks)) if (v.includes("/")) out[k] = v;
    return out;
  }, [body?.outfits, outfit]);
  /** The scene as the worn outfit and the shown canvas arrange it (the same layers on every canvas). */
  const scene = useMemo(
    () => canvasView(outfitView(doc, outfit, drawn, size), onCanvas),
    [doc, outfit, drawn, size, onCanvas],
  );
  const shown = useRef(scene);
  shown.current = scene;

  const inView = (fn: (s: Scene) => Scene) => (s: Scene) =>
    editInOutfit(s, outfit, (v) => editOnCanvas(v, onCanvas, fn), drawn, size);
  const edit = (fn: (s: Scene) => Scene) => h.record(inView(fn));
  const live = (fn: (s: Scene) => Scene) => h.preview(inView(fn));

  const addOutfit = (name: string) => {
    if (outfits.includes(name)) return;
    h.record((s) => ({ ...s, outfits: [...(s.outfits ?? []), { name }] }));
    bodyDraft.record((b) => (b ? { ...b, outfits: [...(b.outfits ?? []), { name }] } : b));
    setWorn(name);
    setSelected([]);
  };
  const removeOutfit = (name: string) => {
    h.record((s) =>
      withChange(
        { ...s, pieces: s.pieces.filter((p) => p.outfit !== name) },
        { outfits: s.outfits?.filter((o) => o.name !== name) },
      ),
    );
    bodyDraft.record((b) => {
      if (!b) return b;
      const { outfits: had, ...rest } = b;
      const left = (had ?? []).filter((o) => o.name !== name);
      const pieces = b.pieces.filter((p) => p.outfit !== name);
      return left.length ? { ...rest, pieces, outfits: left } : { ...rest, pieces };
    });
    setWorn(null);
  };
  const settle = h.settle;

  // ── view state ───────────────────────────────────────────────────────────
  const canvas = useRef<CanvasHandle>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [reference, setReference] = useState<Reference>("grey");
  const [backdrop, setBackdrop] = useState<Backdrop>("panel");
  /** The Reference (the bottom layer) is picked: the inspector shows how it is shown. */
  const [referencePicked, setReferencePicked] = useState(false);
  /** How strongly the Reference shows, 0–100. */
  const [fade, setFade] = useState(45);
  const files = useTopic<FileVersions>(project ? topics.part(project, "files") : null);
  /** A piece picture's URL at its file's current version (keys sizes and hit maps). */
  const src = (rel: string): string => {
    const u = new URL(url(rel));
    const v = files?.versions[`${dir}/${rel}`];
    if (v) u.searchParams.set("v", String(v));
    return u.href;
  };
  const [natural, setNatural] = useState<Record<string, Pt>>(() => {
    const out: Record<string, Pt> = {};
    for (const p of scene.pieces) {
      if (!p.image || !project) continue;
      const n = sizes.get(new URL(url(p.image)).href);
      if (n) out[p.image] = n;
    }
    return out;
  });
  // Sizes found as pictures load, applied once per frame (not once per picture).
  const sizeQueue = useRef<Record<string, Pt>>({});
  const sizeFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(sizeFrame.current), []);
  const noteSize = (rel: string, from: string, n: Pt) => {
    sizes.set(from, n);
    sizeQueue.current[rel] = n;
    if (sizeFrame.current) return;
    sizeFrame.current = requestAnimationFrame(() => {
      sizeFrame.current = 0;
      const q = sizeQueue.current;
      sizeQueue.current = {};
      setNatural((x) => {
        const changed = Object.entries(q).some(
          ([k, v]) => x[k]?.[0] !== v[0] || x[k]?.[1] !== v[1],
        );
        return changed ? { ...x, ...q } : x;
      });
    });
  };

  /** The picture tool open on the selected piece (its picture edited right on the canvas). */
  const [mode, setMode] = useState<Mode | null>(null);
  /** The open picture, to keep (or drop) it when another layer is picked. */
  const control = useRef<PaintControl | null>(null);
  /** How many steps the open picture can take back and redo. */
  const [history, setHistory] = useState<[number, number]>([0, 0]);
  /** Each brush tool's settings, kept between layers and visits. */
  const [brushes, setBrushes] = useState(paintKept.brushes);
  const [color, setColorRaw] = useState(paintKept.color);
  const [swatches, setSwatches] = useState(paintKept.swatches);
  const setBrush = (t: BrushTool, change: Partial<BrushSettings>) =>
    setBrushes((b) => {
      const next = { ...b, [t]: { ...b[t], ...change } };
      paintKept.brushes = next;
      return next;
    });
  const setColor = (c: string) => {
    setColorRaw(c);
    paintKept.color = c;
    setSwatches((list) => {
      const next = [c, ...list.filter((x) => x !== c)].slice(0, 16);
      paintKept.swatches = next;
      return next;
    });
  };
  /** A part just added, to crop once its picture's size is known. */
  const [cropNext, setCropNext] = useState<string | null>(null);
  /** The canvas, in scene pixels: a comment drawn on it names the pieces there (doc 32). */
  const board = useRef<HTMLDivElement>(null);
  const commentOn: Surface = {
    label: `${id}'s scene`,
    key: `rig:${id}${onCanvas ? `:${onCanvas}` : ""}`,
    resolve: (box) => {
      const b = board.current ? boxIn(board.current, size, box) : null;
      const pieces = b ? piecesIn(scene, natural, b, 6) : [];
      return {
        what: pieces.length
          ? `${pieces.slice(0, 2).join(", ")} in ${id}'s scene`
          : `${b ? placeWords(b, size) : "beside"} ${id}'s scene`,
        detail: [
          `The rig scene of \`character:${id}\`: \`.mosim/characters/${id}/scene.json\` (\`mosim anim scene ${id}\` shows it).`,
          b ? `Where: ${whereOn(b, size)}.` : "Where: beside the canvas, not on it.",
          pieces.length ? `Pieces there, top first: ${pieces.join(", ")}.` : "No piece under it.",
        ],
        refs: [`character:${id}`],
      };
    },
  };

  const byName = useMemo(() => new Map(scene.pieces.map((p) => [p.name, p])), [scene.pieces]);
  const first = selected[0] ? byName.get(selected[0]) : undefined;
  const firstSize = first?.image ? natural[first.image] : undefined;
  // Mod+Z and the top bar's undo: the open picture's strokes first, then the scene.
  useUndoKeys(
    mode
      ? {
          undo: () => (history[0] ? control.current?.undo() : h.undo()),
          redo: () => (history[1] ? control.current?.redo() : h.redo()),
          canUndo: history[0] > 0 || h.canUndo,
          canRedo: history[1] > 0 || h.canRedo,
        }
      : h,
  );
  // Strokes not kept yet count as unsaved: Save (top right) keeps the picture first.
  usePending(
    `${project}/${id}/picture`,
    mode && history[0] > 0 ? () => control.current?.done() ?? Promise.resolve() : null,
  );

  // Selection follows the pieces that still exist.
  useEffect(() => {
    setSelected((s) => (s.every((n) => byName.has(n)) ? s : s.filter((n) => byName.has(n))));
  }, [byName]);

  // A picture tool ends when its piece goes.
  useEffect(() => {
    if (mode && !first) setMode(null);
  }, [mode, first]);

  // Alpha maps for picking (best effort: without them, a piece's box picks it).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `src` follows `url` and `files`
  useEffect(() => {
    for (const p of scene.pieces) {
      if (!p.image) continue;
      const from = src(p.image);
      if (hitMaps.has(from)) continue;
      const base = unversioned(from);
      const old = hitLatest.get(base);
      if (old && old !== from) hitMaps.delete(old);
      hitLatest.set(base, from);
      hitMaps.set(from, null);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = from;
      // Decoded off the main thread, then shrunk to a small alpha map.
      img
        .decode()
        .then(() => {
          const k = Math.min(1, 128 / Math.max(img.naturalWidth, img.naturalHeight));
          const w = Math.max(1, Math.round(img.naturalWidth * k));
          const hh = Math.max(1, Math.round(img.naturalHeight * k));
          const c = document.createElement("canvas");
          c.width = w;
          c.height = hh;
          const ctx = c.getContext("2d");
          if (!ctx) return;
          ctx.drawImage(img, 0, 0, w, hh);
          const data = ctx.getImageData(0, 0, w, hh).data;
          const alpha = new Uint8ClampedArray(w * hh);
          for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3] ?? 0;
          if (hitMaps.has(from)) hitMaps.set(from, { w, h: hh, alpha });
        })
        .catch(() => {
          // Not loaded, or a tainted canvas: boxes pick.
        });
    }
  }, [scene.pieces, url, files]);

  const visible = (p: ScenePiece) => !p.hidden;

  /** The top piece drawn at a canvas point (locked pieces are skipped). */
  const pick = (x: number, y: number): ScenePiece | undefined => {
    for (let i = scene.pieces.length - 1; i >= 0; i--) {
      const p = scene.pieces[i];
      if (!p || !isPlaced(p) || !visible(p) || p.locked) continue;
      const n = natural[p.image];
      if (!n) continue;
      const at = inRect(pieceRect(p, n), x, y);
      if (!at) continue;
      const m = hitMaps.get(src(p.image));
      if (!m) return p;
      const ix = Math.min(m.w - 1, Math.floor(at.u * m.w));
      const iy = Math.min(m.h - 1, Math.floor(at.v * m.h));
      if ((m.alpha[iy * m.w + ix] ?? 0) > 24) return p;
    }
    return undefined;
  };

  const shownPlacement = (p: ScenePiece) => ({ x: p.x ?? 0, y: p.y ?? 0, rotate: p.rotate ?? 0 });

  // ── actions ──────────────────────────────────────────────────────────────
  const selectPiece = (name: string, add: boolean) => {
    if (mode) return;
    setSelected((s) =>
      add ? (s.includes(name) ? s.filter((n) => n !== name) : [...s, name]) : [name],
    );
  };

  /** Changes every selected piece that isn't locked. */
  const eachSelected = (fn: (p: ScenePiece) => Change<ScenePiece>) =>
    edit((s) =>
      selected.reduce((acc, n) => {
        const p = acc.pieces.find((q) => q.name === n);
        return p && !p.locked ? updatePiece(acc, n, fn(p)) : acc;
      }, s),
    );

  const removeSelected = async () => {
    if (!selected.length) return;
    const title =
      selected.length === 1 ? `Delete ${selected[0]}?` : `Delete ${selected.length} pieces?`;
    if (!(await confirmDelete({ title }))) return;
    const gone = new Set(selected);
    edit((s) => ({ ...s, pieces: s.pieces.filter((p) => !gone.has(p.name)) }));
    setSelected([]);
  };

  /** The joint the rig has a piece on (it guesses from the name when the scene doesn't say). */
  const rigJoint = (name: string) => body?.pieces.find((b) => b.name === name)?.joint;

  /** Copies the selected layers, each just in front of its original, and picks the copies. */
  const duplicateSelected = () => {
    if (!selected.length) return;
    let added: string[] = [];
    edit((s) => {
      // Names of every outfit's layers count, not just the ones shown.
      const taken = present.current.pieces.map((p) => p.name);
      const r = duplicatePieces(s, selected, rigJoint, taken);
      added = r.added;
      return r.scene;
    });
    setSelected(added);
  };

  /** Renames a layer everywhere the scene names it (every canvas and outfit). */
  const renameLayer = (from: string, typed: string) => {
    const to = partName(
      typed,
      present.current.pieces.map((p) => p.name).filter((n) => n !== from),
    );
    if (to === from) return;
    h.record((s) => renamePiece(s, from, to, rigJoint(from)));
    setSelected((sel) => sel.map((n) => (n === from ? to : n)));
  };

  const nudge = (dx: number, dy: number) =>
    eachSelected((p) => (isPlaced(p) ? { x: p.x + dx, y: p.y + dy } : {}));

  const turn = (by: number) =>
    eachSelected((p) => ({
      rotate: normalTurn((p.rotate ?? 0) + by) || undefined,
    }));

  /** A new body part: the whole master, over it, to crop down to the part. */
  const addPart = async (typed: string) => {
    const ref = server.reference ?? "master.png";
    try {
      const img = await loadImage(url(ref));
      const n: Pt = [img.naturalWidth, img.naturalHeight];
      setNatural((x) => ({ ...x, [ref]: n }));
      const name = partName(
        typed,
        present.current.pieces.map((p) => p.name),
      );
      const piece: ScenePiece = {
        name,
        make: "cut",
        image: ref,
        x: size[0] / 2,
        y: size[1] / 2,
        scale: Math.round((size[0] / n[0]) * 1000) / 1000,
      };
      edit((s) => ({ ...s, pieces: [...s.pieces, piece] }));
      endMode();
      setSelected([name]);
      setCropNext(name);
    } catch (e) {
      toast.error(`The master can't be loaded: ${(e as Error).message}`);
    }
  };

  useEffect(() => {
    if (!cropNext || first?.name !== cropNext || !firstSize) return;
    setCropNext(null);
    setMode("cut");
  }, [cropNext, first?.name, firstSize]);

  // ── picture tools ────────────────────────────────────────────────────────
  const startMode = (m: Mode) => {
    if (!first) {
      // Cutting with nothing picked cuts a new layer out of the Reference.
      if (m === "cut") void addPart("part");
      else toast("Pick a layer first.");
      return;
    }
    if (!isPlaced(first) || !firstSize || first.locked) return;
    if (onCanvas) {
      toast("Pictures are edited on the main canvas: every canvas shares them.");
      return;
    }
    // Another tool on the open picture keeps its changes.
    if (!mode) {
      setSelected([first.name]);
      setHistory([0, 0]);
    }
    setMode(m);
  };

  const endMode = () => {
    setMode(null);
    setHistory([0, 0]);
  };

  /** Keeps the open picture (as Enter does), back to moving layers. */
  const finishEdit = async () => {
    if (!control.current || (await control.current.done())) endMode();
  };

  /** Picks layers; an open picture is kept first. */
  const choose = (names: string[]) => {
    setReferencePicked(false);
    if (!mode) setSelected(names);
    else void finishEdit().then(() => setSelected(names));
  };

  /** The piece's new picture, saved: point the piece at it, moved so nothing shifts. */
  const pictureSaved = (p: ScenePiece, rel: string, shift: Pt) => {
    const r2 = (v: number) => Math.round(v * 100) / 100;
    edit((s) =>
      updatePiece(s, p.name, {
        image: rel,
        previous: p.image,
        x: r2((p.x ?? 0) + shift[0]),
        y: r2((p.y ?? 0) + shift[1]),
      }),
    );
    setHistory([0, 0]);
  };

  // ── keys ─────────────────────────────────────────────────────────────────
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      const k = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      if (mode) {
        // While a picture is open: Enter, Esc and V keep it and go back to moving layers.
        if (mod || e.altKey) return;
        if (k === "enter" || k === "escape" || k === "v") void finishEdit();
        else if (isBrush(mode) && (k === "[" || k === "]")) {
          // Like Photoshop: [ and ] make the brush smaller and bigger.
          const now = brushes[mode].size;
          const by = Math.max(1, Math.round(now * 0.15));
          setBrush(mode, { size: Math.max(1, Math.min(MAX_BRUSH, now + (k === "]" ? by : -by))) });
        } else if (k === "t") startMode("cut");
        else if (k === "c") startMode("crop");
        else if (k === "b") startMode("draw");
        else if (k === "e") startMode("erase");
        else if (k === "r") startMode("restore");
        else return;
        e.preventDefault();
        return;
      }
      if (mod && k === "a") {
        setSelected(scene.pieces.map((p) => p.name));
      } else if (mod && (k === "d" || k === "j") && selected.length) {
        duplicateSelected();
      } else if (e.altKey && !mod && (e.code === "BracketLeft" || e.code === "BracketRight")) {
        // Like Photoshop: Alt+] picks the layer in front, Alt+[ the one behind.
        const n = scene.pieces.length;
        if (!n) return;
        const at = first ? scene.pieces.indexOf(first) : e.code === "BracketRight" ? -1 : n;
        const to = Math.max(0, Math.min(n - 1, at + (e.code === "BracketRight" ? 1 : -1)));
        const p = scene.pieces[to];
        if (p) setSelected([p.name]);
      } else if (mod || e.altKey) {
        return;
      } else if (k === "escape") setSelected([]);
      else if (k === "backspace" || k === "delete") void removeSelected();
      else if (k.startsWith("arrow") && selected.length) {
        const d = e.shiftKey ? 10 : 1;
        nudge(
          k === "arrowleft" ? -d : k === "arrowright" ? d : 0,
          k === "arrowup" ? -d : k === "arrowdown" ? d : 0,
        );
      } else if ((k === "]" || k === "[") && first)
        edit((s) => step(s, first.name, k === "]" ? 1 : -1));
      else if (k === "h" && first)
        edit((s) =>
          updatePiece(s, first.name, {
            hidden: first.hidden ? undefined : true,
          }),
        );
      else if (k === "l" && first)
        edit((s) =>
          updatePiece(s, first.name, {
            locked: first.locked ? undefined : true,
          }),
        );
      else if (k === "t" && first && !first.locked) startMode("cut");
      else if (k === "c" && first && !first.locked) startMode("crop");
      else if (k === "b" && first && !first.locked) startMode("draw");
      else if (k === "e" && first && !first.locked) startMode("erase");
      else if (k === "r" && first && !first.locked) startMode("restore");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  });

  // ── pointer ──────────────────────────────────────────────────────────────
  const world = (e: { clientX: number; clientY: number }): Pt =>
    canvas.current?.toWorld(e.clientX, e.clientY) ?? [0, 0];

  const drag = (move: (ev: PointerEvent) => void, done?: (ev: PointerEvent) => void) => {
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      done?.(ev);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onBoardDown = (e: React.PointerEvent) => {
    const t = e.target as HTMLElement;
    if (e.button !== 0 || t.closest("button, input, textarea, [data-float]")) return;
    if (mode) return;
    const at = world(e);
    const hit = pick(at[0], at[1]);
    if (!hit) return;
    e.stopPropagation();
    e.preventDefault();
    const add = e.shiftKey;
    const names =
      add || selected.includes(hit.name) ? [...new Set([...selected, hit.name])] : [hit.name];
    if (add) selectPiece(hit.name, true);
    else if (!selected.includes(hit.name)) setSelected([hit.name]);
    const start = shown.current;
    const origin = new Map(
      names
        .map((n) => start.pieces.find((p) => p.name === n))
        .filter((p): p is ScenePiece => Boolean(p && isPlaced(p) && !p.locked))
        .map((p) => [p.name, [p.x ?? 0, p.y ?? 0] as Pt]),
    );
    let moved = false;
    drag(
      (ev) => {
        const now = world(ev);
        const dx = now[0] - at[0];
        const dy = now[1] - at[1];
        if (!moved && Math.hypot(dx, dy) < 1) return;
        moved = true;
        live((s) =>
          [...origin].reduce(
            (acc, [n, [x, y]]) =>
              updatePiece(acc, n, {
                x: Math.round(x + dx),
                y: Math.round(y + dy),
              }),
            s,
          ),
        );
      },
      () => moved && settle(),
    );
  };

  const onScaleDown = (e: React.PointerEvent, p: ScenePiece) => {
    e.stopPropagation();
    e.preventDefault();
    const c: Pt = [p.x ?? 0, p.y ?? 0];
    const from = world(e);
    const d0 = Math.max(1, Math.hypot(from[0] - c[0], from[1] - c[1]));
    const s0 = p.scale ?? 1;
    drag(
      (ev) => {
        const now = world(ev);
        const s = s0 * (Math.hypot(now[0] - c[0], now[1] - c[1]) / d0);
        live((x) =>
          updatePiece(x, p.name, {
            scale: Math.max(0.01, Math.round(s * 1000) / 1000),
          }),
        );
      },
      () => settle(),
    );
  };

  const onRotateDown = (e: React.PointerEvent, p: ScenePiece) => {
    e.stopPropagation();
    e.preventDefault();
    const c: Pt = [p.x ?? 0, p.y ?? 0];
    const from = world(e);
    const a0 = Math.atan2(from[1] - c[1], from[0] - c[0]);
    const r0 = p.rotate ?? 0;
    drag(
      (ev) => {
        const now = world(ev);
        let r = normalTurn(r0 + ((Math.atan2(now[1] - c[1], now[0] - c[0]) - a0) * 180) / Math.PI);
        if (ev.shiftKey) r = Math.round(r / 15) * 15;
        live((x) => updatePiece(x, p.name, { rotate: r }));
      },
      () => settle(),
    );
  };

  // ── render ───────────────────────────────────────────────────────────────
  const surface = BACKDROPS.find((b) => b.value === backdrop)?.className;
  const refUrl = url(master?.image ?? server.reference ?? "master.png");
  const index = first ? scene.pieces.indexOf(first) : -1;
  const count = scene.pieces.length;

  const boxStyle = (p: ScenePiece, n: Pt, at = shownPlacement(p)): React.CSSProperties => {
    const s = p.scale ?? 1;
    return {
      left: at.x - (n[0] * s) / 2,
      top: at.y - (n[1] * s) / 2,
      width: n[0] * s,
      height: n[1] * s,
      transform: `rotate(${at.rotate}deg)${p.flip ? " scaleX(-1)" : ""}`,
    };
  };

  return (
    <div className="flex min-h-0 flex-1">
      <LayersPanel
        character={id}
        scene={scene}
        selected={selected}
        url={url}
        masterUrl={refUrl}
        masterName={onCanvas ?? "Master"}
        reference={reference}
        onReference={setReference}
        referencePicked={referencePicked}
        fade={fade}
        onPickReference={() => {
          const pick = () => {
            setSelected([]);
            setReferencePicked(true);
          };
          if (mode) void finishEdit().then(pick);
          else pick();
        }}
        onSelect={choose}
        onChange={(names, change, still) => {
          const fn = (s: Scene) => names.reduce((acc, n) => updatePiece(acc, n, change), s);
          if (still) live(fn);
          else edit(fn);
        }}
        onSettle={settle}
        onMove={(name, to) => edit((s) => reorder(s, name, to))}
        onAdd={(name) => void addPart(name)}
        onRemove={removeSelected}
        onDuplicate={duplicateSelected}
        onRename={renameLayer}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PoseStrip>
          {mode ? (
            <SceneTools
              tool={mode}
              brush={brushes[isBrush(mode) ? mode : "draw"]}
              color={color}
              swatches={swatches}
              onBrush={(change) => {
                if (isBrush(mode)) setBrush(mode, change);
              }}
              onColor={setColor}
              onApply={() => void finishEdit()}
            />
          ) : (
            <>
              <PoseTabs
                main={url(server.reference ?? "master.png")}
                masters={doc.masters ?? []}
                url={url}
                canvas={onCanvas}
                onCanvas={(name) => {
                  setCanvasName(name);
                }}
                onAsk={(what) => void runJob(masterJob(id, what))}
                onRemove={(name) => {
                  if (onCanvas === name) setCanvasName(null);
                  edit((s) => ({
                    ...s,
                    masters: (s.masters ?? []).filter((m) => m.name !== name),
                  }));
                }}
              />
              <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">
                <OutfitSwitch
                  outfits={outfits}
                  outfit={outfit}
                  onWear={(o) => {
                    setWorn(o);
                    choose([]);
                  }}
                  onAdd={addOutfit}
                  onRemove={removeOutfit}
                />
                <span className="mx-1 h-4 w-px bg-line" />
                <CanvasSize size={size} onChange={(canvas) => edit((s) => ({ ...s, canvas }))} />
                <span className="mx-1 h-4 w-px bg-line" />
                <Button
                  size="sm"
                  variant="ghost"
                  icon={LassoIcon}
                  onClick={() => void addPart("part")}
                >
                  Cut new layer
                </Button>
                <span className="h-4 w-px bg-line" />
                <Select
                  size="sm"
                  label="Canvas background"
                  value={backdrop}
                  onChange={setBackdrop}
                  className="border-transparent bg-transparent shadow-none"
                  options={BACKDROPS.map((b) => ({
                    value: b.value,
                    label: (
                      <span className="flex items-center gap-1.5">
                        <span
                          aria-hidden
                          className={cn("size-3 rounded-full border border-line-2", b.className)}
                        />
                        {b.label}
                      </span>
                    ),
                  }))}
                />
              </div>
            </>
          )}
        </PoseStrip>
        <CanvasViewport
          label="Scene canvas"
          fitKey={id}
          handle={canvas}
          onBackground={() => {
            if (!mode) setSelected([]);
          }}
          overlay={<Commentable surface={commentOn} />}
          palette={
            <ToolPalette
              tool={mode}
              canEdit={Boolean(
                first && isPlaced(first) && firstSize && !first.locked && selected.length === 1,
              )}
              layer={
                first && isPlaced(first)
                  ? {
                      locked: first.locked === true,
                      mirrored: first.flip === true,
                      onTurn: turn,
                      onMirror: () => eachSelected((p) => ({ flip: p.flip ? undefined : true })),
                      onFlip: () => eachSelected(flippedUpsideDown),
                      onStep: (by) => edit((s) => step(s, first.name, by)),
                      canForward: selected.length === 1 && index < count - 1,
                      canBackward: selected.length === 1 && index > 0,
                      joints: selected.length === 1 ? (body?.joints.map((j) => j.name) ?? []) : [],
                      joint: first.joint,
                      onJoint: (joint) => edit((s) => updatePiece(s, first.name, { joint })),
                      onRedraw: () => void runJob(sceneJob(id, doc, selected, outfit)),
                      onRemove: () => void removeSelected(),
                    }
                  : null
              }
              onTool={startMode}
              onMove={() => void finishEdit()}
            />
          }
        >
          {(view) => (
            <div
              ref={board}
              className={cn(
                "relative rounded-[var(--radius-sheet)] shadow-raised ring-1 ring-line",
                surface,
              )}
              style={{ width: size[0], height: size[1] }}
              onPointerDown={onBoardDown}
            >
              {reference !== "off" ? (
                <img
                  src={refUrl}
                  alt=""
                  draggable={false}
                  className="pointer-events-none absolute inset-0 size-full"
                  style={{
                    opacity: fade / 100,
                    filter: reference === "grey" ? "grayscale(1)" : undefined,
                  }}
                />
              ) : null}

              {scene.pieces.map((p) => {
                if (!isPlaced(p)) return null;
                const n = natural[p.image];
                // The open picture is drawn by its editor, in the same place.
                const open = mode !== null && p.name === first?.name;
                return (
                  <img
                    key={p.name}
                    src={url(p.image)}
                    alt={p.name}
                    draggable={false}
                    className={cn(
                      "pointer-events-none absolute max-w-none",
                      (!visible(p) || open) && "hidden",
                    )}
                    style={n ? boxStyle(p, n) : { visibility: "hidden" }}
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      noteSize(p.image, img.src, [img.naturalWidth, img.naturalHeight]);
                    }}
                  />
                );
              })}

              {selected.map((name) => {
                const p = byName.get(name);
                const n = p?.image ? natural[p.image] : undefined;
                if (!p || !isPlaced(p) || !n || mode) return null;
                return (
                  <Selection
                    key={name}
                    piece={p}
                    src={url(p.image)}
                    natural={n}
                    at={shownPlacement(p)}
                    zoom={view.z}
                    handles={selected.length === 1 && !p.locked}
                    onScale={(e) => onScaleDown(e, p)}
                    onRotate={(e) => onRotateDown(e, p)}
                  />
                );
              })}

              {mode && first && isPlaced(first) && firstSize && project ? (
                <ScenePaint
                  key={`${first.name}:${first.image}`}
                  project={project}
                  character={id}
                  piece={first}
                  natural={firstSize}
                  src={src(first.image)}
                  reference={refUrl}
                  canvasSize={size}
                  tool={mode}
                  brush={brushes[isBrush(mode) ? mode : "draw"]}
                  color={color}
                  zoom={view.z}
                  world={world}
                  control={control}
                  onHistory={(u, r) => setHistory([u, r])}
                  onSaved={(rel, shift) => pictureSaved(first, rel, shift)}
                />
              ) : null}
            </div>
          )}
        </CanvasViewport>
      </div>

      {referencePicked ? (
        <SceneInspector
          reference={reference}
          referenceName={onCanvas ?? "main"}
          referenceUrl={refUrl}
          fade={fade}
          onReference={setReference}
          onFade={setFade}
          onCutNew={() => void addPart("part")}
        />
      ) : null}
    </div>
  );
}

// ── layers ────────────────────────────────────────────────────────────────

const ROW = 44;
const MASTER_LABEL: Record<Reference, string> = {
  grey: "grey",
  colour: "colour",
  off: "hidden",
};

/**
 * The pieces as layers, front first, over the master as the background layer. Like Photoshop:
 * click the eye to show or hide (drag down the eyes for many, Alt-click to show only one),
 * Shift-click a range, Mod-click to add, drag to reorder.
 */
function LayersPanel({
  character,
  scene,
  selected,
  url,
  masterUrl,
  masterName,
  reference,
  onReference,
  onSelect,
  onChange,
  onSettle,
  onMove,
  onAdd,
  onRemove,
  onDuplicate,
  onRename,
  referencePicked,
  fade,
  onPickReference,
}: {
  /** The character id: a layer dragged into Ask Mosim is its part. */
  character: string;
  scene: Scene;
  selected: string[];
  url: (rel: string) => string;
  /** The shown canvas's master. */
  masterUrl: string;
  masterName: string;
  reference: Reference;
  onReference: (r: Reference) => void;
  onSelect: (names: string[]) => void;
  /** Changes the named pieces; `live` keeps it out of history until `onSettle`. */
  onChange: (names: string[], change: Change<ScenePiece>, live?: boolean) => void;
  /** Records the live changes since the first one as one step. */
  onSettle: () => void;
  onMove: (name: string, to: number) => void;
  /** A new body part, named as typed. */
  onAdd: (name: string) => void;
  onRemove: () => void;
  onDuplicate: () => void;
  onRename: (from: string, to: string) => void;
  /** The Reference row is picked (its settings show on the right). */
  referencePicked: boolean;
  /** How strongly the Reference shows, 0–100. */
  fade: number;
  onPickReference: () => void;
}) {
  const count = scene.pieces.length;
  const [filter, setFilter] = useState("");
  // Front first, like a layers panel.
  const rows = useMemo(() => {
    const q = filter.trim().toLowerCase().replaceAll(" ", "_");
    const all = [...scene.pieces].reverse();
    return q ? all.filter((p) => p.name.includes(q)) : all;
  }, [scene.pieces, filter]);
  const at = useMemo(() => new Map(scene.pieces.map((p, i) => [p.name, i])), [scene.pieces]);
  /** Where a dragged layer would land: before (in front of) or after the row. */
  const [over, setOver] = useState<{ name: string; after: boolean } | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  /** The layer being renamed and what's typed so far. */
  const [renaming, setRenaming] = useState<{ name: string; text: string } | null>(null);
  /** The last plain or Mod click, where Shift-click ranges start. */
  const anchor = useRef<string | null>(null);
  /** Dragging down the eyes: what they become. */
  const eyes = useRef<{ hidden: boolean } | null>(null);
  const [lastReference, setLastReference] = useState<Exclude<Reference, "off">>("grey");
  const picked = scene.pieces.filter((p) => selected.includes(p.name));
  const allLocked = picked.length > 0 && picked.every((p) => p.locked);

  const add = () => {
    if (naming === null) return;
    onAdd(naming);
    setNaming(null);
  };

  const startRename = (name: string) => setRenaming({ name, text: name.replaceAll("_", " ") });
  /** Right-click on a layer: it acts on the selection, which the right-click picked. */
  const rowMenu = (p: ScenePiece): (MenuItem | "separator")[] => [
    { label: "Duplicate", icon: Copy, shortcut: "Mod+D", onSelect: onDuplicate },
    {
      label: "Rename",
      icon: Pencil,
      disabled: selected.length > 1,
      onSelect: () => startRename(p.name),
    },
    "separator",
    { label: "Delete", icon: Trash2, danger: true, shortcut: "Delete", onSelect: onRemove },
  ];
  const finishRename = () => {
    if (renaming?.text.trim()) onRename(renaming.name, renaming.text);
    setRenaming(null);
  };

  const click = (e: React.MouseEvent, name: string) => {
    const from = anchor.current ? rows.findIndex((p) => p.name === anchor.current) : -1;
    if (e.shiftKey && from >= 0) {
      const to = rows.findIndex((p) => p.name === name);
      const [a, b] = from < to ? [from, to] : [to, from];
      onSelect(rows.slice(a, b + 1).map((p) => p.name));
      return;
    }
    anchor.current = name;
    if (e.metaKey || e.ctrlKey) {
      onSelect(selected.includes(name) ? selected.filter((n) => n !== name) : [...selected, name]);
    } else onSelect([name]);
  };

  const eyeDown = (e: React.PointerEvent, p: ScenePiece) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (e.altKey) {
      // Show only this one; again shows them all.
      const others = scene.pieces.filter((q) => q.name !== p.name);
      const solo = !p.hidden && others.every((q) => q.hidden);
      if (solo)
        onChange(
          others.map((q) => q.name),
          { hidden: undefined },
        );
      else {
        onChange([p.name], { hidden: undefined }, true);
        onChange(
          others.map((q) => q.name),
          { hidden: true },
          true,
        );
        onSettle();
      }
      return;
    }
    eyes.current = { hidden: !p.hidden };
    onChange([p.name], { hidden: p.hidden ? undefined : true }, true);
    const up = () => {
      window.removeEventListener("pointerup", up);
      if (eyes.current) onSettle();
      eyes.current = null;
    };
    window.addEventListener("pointerup", up);
  };

  const eyeEnter = (p: ScenePiece) => {
    const d = eyes.current;
    if (!d || Boolean(p.hidden) === d.hidden) return;
    onChange([p.name], { hidden: d.hidden ? true : undefined }, true);
  };

  const showMaster = () => {
    if (reference === "off") onReference(lastReference);
    else {
      setLastReference(reference);
      onReference("off");
    }
  };

  return (
    <nav className="flex w-64 shrink-0 flex-col border-r border-line">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line pr-2 pl-4">
        <span className="text-sm font-medium text-fg">Layers</span>
        <span className="text-xs text-faint tabular-nums">{count}</span>
        <div className="ml-auto flex items-center gap-0.5">
          <IconButton
            size="sm"
            icon={Lock}
            label={allLocked ? "Unlock selected" : "Lock selected"}
            active={allLocked}
            disabled={picked.length === 0}
            onClick={() =>
              onChange(
                picked.map((p) => p.name),
                { locked: allLocked ? undefined : true },
              )
            }
          />
          <IconButton
            size="sm"
            icon={Plus}
            label="Add body part"
            active={naming !== null}
            onClick={() => setNaming((n) => (n === null ? "" : null))}
          />
          <IconButton
            size="sm"
            icon={Trash2}
            label="Delete selected"
            shortcut="Delete"
            disabled={picked.length === 0}
            onClick={onRemove}
          />
          <Menu
            trigger={<IconButton icon={MoreHorizontal} label="Layer options" />}
            items={[
              {
                label: "Duplicate",
                icon: Copy,
                shortcut: "Mod+D",
                disabled: picked.length === 0,
                onSelect: onDuplicate,
              },
              {
                label: "Rename",
                icon: Pencil,
                disabled: picked.length !== 1,
                onSelect: () => {
                  const p = picked[0];
                  if (p) startRename(p.name);
                },
              },
              "separator",
              {
                label: "Show all layers",
                icon: Eye,
                disabled: !scene.pieces.some((p) => p.hidden),
                onSelect: () =>
                  onChange(
                    scene.pieces.filter((p) => p.hidden).map((p) => p.name),
                    { hidden: undefined },
                  ),
              },
              {
                label: "Unlock all layers",
                icon: Lock,
                disabled: !scene.pieces.some((p) => p.locked),
                onSelect: () =>
                  onChange(
                    scene.pieces.filter((p) => p.locked).map((p) => p.name),
                    { locked: undefined },
                  ),
              },
              "separator",
              {
                label: "Select all layers",
                shortcut: "Mod+A",
                disabled: count === 0,
                onSelect: () => onSelect(scene.pieces.map((p) => p.name)),
              },
              {
                label: "Deselect layers",
                shortcut: "Esc",
                disabled: selected.length === 0,
                onSelect: () => onSelect([]),
              },
            ]}
          />
        </div>
      </div>
      {count > 8 ? (
        <SearchInput
          value={filter}
          onChange={setFilter}
          placeholder="Find a layer"
          className="px-2 pb-2"
        />
      ) : null}
      {naming !== null ? (
        <div className="flex items-center gap-1 px-2 pb-2">
          <Input
            autoFocus
            aria-label="Body part name"
            placeholder="Name, e.g. arm_left"
            value={naming}
            onChange={(e) => setNaming(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
              else if (e.key === "Escape") setNaming(null);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
            className="min-w-0 flex-1"
          />
          <Button size="sm" variant="primary" onClick={add}>
            Add
          </Button>
        </div>
      ) : null}
      {count === 0 && naming === null ? (
        <div className="grid gap-3 px-4 py-2 text-xs text-muted">
          <p>
            No layers. Add a body part: it starts as the whole master, and you draw around the part
            to keep.
          </p>
          <Button
            size="sm"
            icon={Plus}
            className="justify-self-start"
            onClick={() => setNaming("")}
          >
            Add body part
          </Button>
        </div>
      ) : null}
      {count > 0 && rows.length === 0 ? (
        <p className="px-4 py-2 text-xs text-faint">No layer named like that.</p>
      ) : null}
      <VirtualList
        className="min-h-0 flex-1 px-2"
        items={rows}
        rowHeight={ROW}
        getKey={(p) => p.name}
        scrollTo={selected[0] ? rows.findIndex((p) => p.name === selected[0]) : undefined}
        render={(p) => {
          const on = selected.includes(p.name);
          const drop = over?.name === p.name ? over : null;
          return (
            <div className="relative py-px" style={{ height: ROW }}>
              {drop ? (
                <span
                  className={cn(
                    "pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-accent",
                    drop.after ? "-bottom-px" : "-top-px",
                  )}
                />
              ) : null}
              <ContextMenu items={rowMenu(p)}>
                <div
                  className={cn(
                    "group flex h-full items-center gap-1 rounded-[var(--radius-card)] pr-1 transition-colors duration-[var(--dur-fast)]",
                    on ? "bg-selected" : "hover:bg-surface-2",
                  )}
                >
                  <button
                    type="button"
                    aria-label={p.hidden ? `Show ${p.name}` : `Hide ${p.name}`}
                    title={
                      p.hidden
                        ? "Show (H) · Alt-click: show only this"
                        : "Hide (H) · Alt-click: show only this"
                    }
                    onPointerDown={(e) => eyeDown(e, p)}
                    onPointerEnter={() => eyeEnter(p)}
                    className={cn(
                      "grid h-full w-7 shrink-0 place-items-center rounded-[var(--radius-control)] transition-colors duration-[var(--dur-fast)] hover:text-fg",
                      p.hidden ? "text-faint/60" : "text-muted",
                    )}
                  >
                    {p.hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                  </button>
                  <button
                    type="button"
                    draggable
                    title={p.name}
                    onDragStart={(e) => {
                      e.dataTransfer.setData("text/x-piece", p.name);
                      setRef(e.dataTransfer, `part:${character}/${p.name}`, p.name);
                    }}
                    onDragOver={(e) => {
                      if (!e.dataTransfer.types.includes("text/x-piece")) return;
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      const after = e.clientY > r.top + r.height / 2;
                      setOver((o) =>
                        o?.name === p.name && o.after === after ? o : { name: p.name, after },
                      );
                    }}
                    onDragLeave={() => setOver((o) => (o?.name === p.name ? null : o))}
                    onDragEnd={() => setOver(null)}
                    onDrop={(e) => {
                      const name = e.dataTransfer.getData("text/x-piece");
                      const after = over?.after ?? false;
                      setOver(null);
                      const f = at.get(name);
                      const t = at.get(p.name);
                      if (!name || name === p.name || f === undefined || t === undefined) return;
                      // Rows run front first: before a row is in front of it.
                      onMove(name, (after ? t : t + 1) - (f < t ? 1 : 0));
                    }}
                    className={cn(
                      "flex min-w-0 items-center gap-2.5 text-left",
                      renaming?.name !== p.name && "flex-1",
                    )}
                    onClick={(e) => click(e, p.name)}
                    onContextMenu={() => {
                      if (!on) onSelect([p.name]);
                    }}
                    onDoubleClick={() => startRename(p.name)}
                  >
                    <span
                      className={cn(
                        "checker grid size-8 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-small)] border",
                        on ? "border-accent/60" : "border-line",
                        p.hidden && "opacity-40",
                      )}
                    >
                      {p.image ? (
                        <img
                          src={url(p.image)}
                          alt=""
                          draggable={false}
                          className="max-h-7 max-w-7 object-contain"
                        />
                      ) : null}
                    </span>
                    <span className={cn("grid min-w-0", renaming?.name === p.name && "hidden")}>
                      <span
                        className={cn(
                          "truncate text-sm first-letter:uppercase",
                          !isPlaced(p) || p.hidden ? "text-faint" : "text-fg",
                        )}
                      >
                        {p.name.replaceAll("_", " ")}
                      </span>
                      {!isPlaced(p) ? (
                        <span className="text-2xs text-faint">not drawn</span>
                      ) : p.joint ? (
                        <span className="truncate text-2xs text-faint">
                          on {p.joint.replaceAll("_", " ")}
                        </span>
                      ) : null}
                    </span>
                  </button>
                  {renaming?.name === p.name ? (
                    <RenameField
                      value={renaming.text}
                      onChange={(text) => setRenaming({ name: p.name, text })}
                      onDone={finishRename}
                      onCancel={() => setRenaming(null)}
                    />
                  ) : null}
                  <IconButton
                    size="sm"
                    icon={Lock}
                    label={p.locked ? "Unlock (L)" : "Lock (L)"}
                    active={p.locked === true}
                    className={cn(!p.locked && "opacity-0 group-hover:opacity-100")}
                    onClick={() => onChange([p.name], { locked: p.locked ? undefined : true })}
                  />
                </div>
              </ContextMenu>
            </div>
          );
        }}
      />
      {/* The master: the background layer, always at the back. */}
      <div className="px-2 pb-1">
        <div
          className={cn(
            "flex items-center gap-1 rounded-[var(--radius-card)] border-t border-line pt-1 pr-1",
            referencePicked && "bg-selected",
          )}
        >
          <button
            type="button"
            aria-label={reference === "off" ? "Show the master" : "Hide the master"}
            title={reference === "off" ? "Show the master" : "Hide the master"}
            onClick={showMaster}
            className={cn(
              "grid h-9 w-7 shrink-0 place-items-center rounded-[var(--radius-control)] transition-colors duration-[var(--dur-fast)] hover:text-fg",
              reference === "off" ? "text-faint/60" : "text-muted",
            )}
          >
            {reference === "off" ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          </button>
          <button
            type="button"
            title="The picture the layers are cut from: always at the back"
            onClick={onPickReference}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          >
            <span
              className={cn(
                "checker grid size-8 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-small)] border border-line",
                reference === "off" && "opacity-40",
              )}
            >
              <img
                src={masterUrl}
                alt=""
                draggable={false}
                className={cn(
                  "max-h-7 max-w-7 object-contain",
                  reference === "grey" && "grayscale",
                )}
              />
            </span>
            <span className="grid min-w-0 flex-1">
              <span
                className={cn("truncate text-sm", reference === "off" ? "text-faint" : "text-fg")}
              >
                Reference
              </span>
              <span className="truncate text-2xs text-faint capitalize">
                {masterName.replaceAll("_", " ")} pose · {MASTER_LABEL[reference]}
              </span>
            </span>
            {reference !== "off" ? (
              <span className="font-mono text-2xs text-faint tabular-nums">{fade}%</span>
            ) : null}
          </button>
          <Lock className="mx-1.5 size-3.5 shrink-0 text-faint" aria-label="Always at the back" />
        </div>
      </div>
    </nav>
  );
}

/** The name box over a layer row; Enter or clicking away keeps the name, Esc drops it. */
function RenameField({
  value,
  onChange,
  onDone,
  onCancel,
}: {
  value: string;
  onChange: (text: string) => void;
  onDone: () => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  /** Enter or Esc already ended it (the blur as the box goes doesn't count). */
  const ended = useRef(false);
  const end = (fn: () => void) => {
    if (ended.current) return;
    ended.current = true;
    fn();
  };
  // Focused after a menu that opened it hands focus back to its button.
  useEffect(() => {
    const t = setTimeout(() => {
      ref.current?.focus();
      ref.current?.select();
    }, 0);
    return () => clearTimeout(t);
  }, []);
  return (
    <Input
      ref={ref}
      aria-label="Layer name"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => end(onDone)}
      onKeyDown={(e) => {
        if (e.key === "Enter") end(onDone);
        else if (e.key === "Escape") end(onCancel);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      className="h-7 min-w-0 flex-1"
    />
  );
}

// ── poses ──────────────────────────────────────────────────────────────────

/** The canvas size, width × height, typed or scrubbed. */
function CanvasSize({ size, onChange }: { size: Pt; onChange: (size: Pt) => void }) {
  const set = (i: 0 | 1, v: number) => {
    const n = Math.max(16, Math.min(8192, Math.round(v)));
    if (n === size[i]) return;
    onChange(i === 0 ? [n, size[1]] : [size[0], n]);
  };
  return (
    <div className="flex items-center gap-1" title="Canvas size">
      <NumberField
        label="W"
        min={16}
        max={8192}
        value={size[0]}
        onCommit={(v) => set(0, v)}
        className="w-[72px]"
      />
      <span className="text-2xs text-faint">×</span>
      <NumberField
        label="H"
        min={16}
        max={8192}
        value={size[1]}
        onCommit={(v) => set(1, v)}
        className="w-[72px]"
      />
    </div>
  );
}

const NEW_OUTFIT = "__new";
const REMOVE_OUTFIT = "__remove";
const BASE_LOOK = "__base";

/**
 * Which outfit the scene shows (the base look, or one outfit): the same switch as in Animate.
 * "New outfit…" names one, and it starts as the base look; the worn one can be removed here.
 */
function OutfitSwitch({
  outfits,
  outfit,
  onWear,
  onAdd,
  onRemove,
}: {
  outfits: string[];
  outfit: string | null;
  onWear: (outfit: string | null) => void;
  onAdd: (name: string) => void;
  /** Takes an outfit (and the layers only it has) out of the scene and the body. */
  onRemove: (name: string) => void;
}) {
  const [naming, setNaming] = useState<string | null>(null);
  const valid = naming !== null && /^[a-z][a-z0-9_]*$/.test(naming) && !outfits.includes(naming);
  const remove = async (name: string) => {
    if (
      await confirmDelete({
        title: `Remove outfit ${name}?`,
        description: "The layers only it has go too.",
        action: "Remove",
      })
    )
      onRemove(name);
  };
  const add = () => {
    if (!valid || naming === null) return;
    onAdd(naming);
    setNaming(null);
  };
  return (
    <div className="relative">
      <Select
        size="sm"
        label="Outfit"
        value={outfit ?? BASE_LOOK}
        onChange={(v) => {
          if (v === NEW_OUTFIT) setNaming("");
          else if (v === REMOVE_OUTFIT && outfit) void remove(outfit);
          else onWear(v === BASE_LOOK ? null : v);
        }}
        options={[
          { value: BASE_LOOK, label: "Base look" },
          ...outfits.map((o) => ({ value: o, label: o.replaceAll("_", " ") })),
          { value: NEW_OUTFIT, label: "New outfit…" },
          ...(outfit
            ? [{ value: REMOVE_OUTFIT, label: `Remove ${outfit.replaceAll("_", " ")}…` }]
            : []),
        ]}
      />
      {naming !== null ? (
        <div
          className={cn(
            float,
            "absolute top-full right-0 z-30 mt-1.5 flex w-64 items-center gap-1",
          )}
        >
          <Input
            autoFocus
            aria-label="New outfit name"
            placeholder="e.g. knight"
            value={naming}
            onChange={(e) => setNaming(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_"))}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
              else if (e.key === "Escape") setNaming(null);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
            className="min-w-0 flex-1 font-mono"
          />
          <Button size="sm" variant="primary" icon={Plus} disabled={!valid} onClick={add}>
            Add
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The strip over the canvas holding the pose tabs, like a document's tabs. */
function PoseStrip({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative z-30 flex h-10 min-w-0 shrink-0 items-center border-b border-line px-1.5">
      {children}
    </div>
  );
}

/**
 * The master canvases as tabs over the canvas, three in view, the rest a scroll away: the main
 * master first (what the rig uses), then each pose. `+` asks the agent for another.
 */
function PoseTabs({
  main,
  masters,
  url,
  canvas,
  onCanvas,
  onAsk,
  onRemove,
}: {
  main: string;
  masters: SceneMaster[];
  url: (rel: string) => string;
  canvas: string | null;
  onCanvas: (name: string | null) => void;
  onAsk: (what: string) => void;
  onRemove: (name: string) => void;
}) {
  const [asking, setAsking] = useState<string | null>(null);
  const ask = () => {
    if (asking === null) return;
    onAsk(asking);
    setAsking(null);
  };
  const tabs = [
    { name: null, label: "Main", image: main, note: "The main master: the rig uses this one" },
    ...masters.map((m) => ({
      name: m.name,
      label: m.name.replaceAll("_", " "),
      image: url(m.image),
      note: m.note,
    })),
  ];
  return (
    <div className="relative min-w-0">
      <div className="flex min-w-0 items-center gap-1">
        <div
          data-scroll
          className="flex min-w-0 gap-0.5 overflow-x-auto [scrollbar-width:none]"
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {tabs.map((t) => {
            const on = canvas === t.name;
            return (
              <div
                key={t.name ?? ""}
                className={cn(
                  "group relative flex h-7 shrink-0 items-center rounded-[var(--radius-control)] transition-colors duration-[var(--dur-fast)]",
                  on ? "bg-surface-2" : "hover:bg-surface-2/60",
                )}
              >
                <button
                  type="button"
                  title={t.note ?? t.label}
                  aria-pressed={on}
                  onClick={() => onCanvas(t.name)}
                  className={cn(
                    "flex h-full min-w-0 items-center gap-1.5 pl-1 text-left",
                    t.name === null ? "pr-2.5" : "pr-6",
                  )}
                >
                  <span className="grid size-5 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-small)] bg-surface-3">
                    <img
                      src={t.image}
                      alt=""
                      draggable={false}
                      className="max-h-4 max-w-4 object-contain"
                    />
                  </span>
                  <span
                    className={cn("truncate text-sm capitalize", on ? "text-fg" : "text-muted")}
                  >
                    {t.label}
                  </span>
                </button>
                {t.name !== null ? (
                  <IconButton
                    size="sm"
                    icon={X}
                    label="Remove this pose (its picture stays)"
                    className="absolute top-1/2 right-0.5 size-5 -translate-y-1/2 opacity-0 group-hover:opacity-100"
                    onClick={() => {
                      const name = t.name;
                      if (name !== null) onRemove(name);
                    }}
                  />
                ) : null}
              </div>
            );
          })}
        </div>
        <IconButton
          size="sm"
          icon={Plus}
          className="text-iris"
          label="Ask for another pose to animate from"
          active={asking !== null}
          onClick={() => setAsking((a) => (a === null ? "" : null))}
        />
      </div>
      {asking !== null ? (
        <div
          className={cn(float, "absolute top-full left-0 z-30 mt-1.5 flex w-80 items-center gap-1")}
        >
          <Input
            autoFocus
            aria-label="What the new pose shows"
            placeholder="e.g. idle, side view, sword raised"
            value={asking}
            onChange={(e) => setAsking(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") ask();
              else if (e.key === "Escape") setAsking(null);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
            className="min-w-0 flex-1"
          />
          <Button size="sm" variant="primary" icon={Sparkles} onClick={ask}>
            Ask
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// ── toolbars ──────────────────────────────────────────────────────────────

/**
 * The picked layer's controls, floating just above it on the canvas (like Canva), the same size
 * at any zoom.
 */
// ── canvas bits ───────────────────────────────────────────────────────────

function Selection({
  piece: p,
  src,
  natural,
  at,
  zoom,
  handles,
  onScale,
  onRotate,
}: {
  piece: ScenePiece;
  src: string;
  natural: Pt;
  at: { x: number; y: number; rotate: number };
  zoom: number;
  handles: boolean;
  onScale: (e: React.PointerEvent) => void;
  onRotate: (e: React.PointerEvent) => void;
}) {
  const s = p.scale ?? 1;
  const inv = `scale(${1 / zoom})`;
  const corner = "absolute size-2.5 rounded-full border border-accent bg-surface shadow-raised";
  // The outline traces what is drawn: the picture's alpha grown by 3 screen pixels, less itself.
  const ring = 3 / (zoom * s);
  const pad = Math.ceil(ring + 2);
  const filter = `sel-${p.name}`;
  return (
    <div
      className="pointer-events-none absolute outline-accent/35 outline-solid"
      style={{
        left: at.x,
        top: at.y,
        width: natural[0] * s,
        height: natural[1] * s,
        outlineWidth: 1 / zoom,
        transform: `translate(-50%, -50%) rotate(${at.rotate}deg)`,
      }}
    >
      <svg
        aria-hidden
        viewBox={`0 0 ${natural[0]} ${natural[1]}`}
        className="absolute inset-0 size-full overflow-visible text-accent"
        style={p.flip ? { transform: "scaleX(-1)" } : undefined}
      >
        <filter
          id={filter}
          filterUnits="userSpaceOnUse"
          x={-pad}
          y={-pad}
          width={natural[0] + pad * 2}
          height={natural[1] + pad * 2}
        >
          <feMorphology in="SourceAlpha" operator="dilate" radius={ring} result="grown" />
          <feComposite in="grown" in2="SourceAlpha" operator="out" result="edge" />
          <feFlood floodColor="currentColor" />
          <feComposite in2="edge" operator="in" />
        </filter>
        <image href={src} width={natural[0]} height={natural[1]} filter={`url(#${filter})`} />
      </svg>
      {handles ? (
        <>
          {(
            [
              ["0%", "0%", "cursor-nwse-resize"],
              ["100%", "0%", "cursor-nesw-resize"],
              ["0%", "100%", "cursor-nesw-resize"],
              ["100%", "100%", "cursor-nwse-resize"],
            ] as const
          ).map(([l, t, cur]) => (
            <span
              key={`${l}${t}`}
              onPointerDown={onScale}
              className={cn(corner, "pointer-events-auto", cur)}
              style={{
                left: l,
                top: t,
                transform: `${inv} translate(-50%, -50%)`,
                transformOrigin: "0 0",
              }}
            />
          ))}
          <span
            onPointerDown={onRotate}
            title="Turn (shift snaps to 15°)"
            className="pointer-events-auto absolute grid size-5 cursor-grab place-items-center rounded-full border border-line-2 bg-surface text-muted shadow-raised [&_svg]:size-3"
            style={{
              left: "50%",
              top: 0,
              transform: `${inv} translate(-50%, -190%)`,
              transformOrigin: "0 0",
            }}
          >
            <RotateCw aria-hidden strokeWidth={2} />
          </span>
        </>
      ) : null}
    </div>
  );
}
