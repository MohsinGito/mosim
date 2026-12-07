import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { LayerTransform } from "@/generated/LayerTransform";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import type { PicOp } from "@/generated/PicOp";
import type { PicState } from "@/generated/PicState";
import {
  Button,
  EmptyState,
  IconButton,
  Input,
  InspectorSection,
  Menu,
  type MenuItem,
  NumberField,
  Popover,
  PropGrid,
  PropLabel,
  Resizable,
  Segmented,
  SliderField,
  SliderNumber,
  Spinner,
  Switch,
  Tabs,
} from "@/kit";
import { CheckIcon, EyeIcon, HistoryIcon, UploadIcon } from "@/kit/icons";
import { useUndoKeys } from "@/lib/history";
import { cn, fileName } from "@/lib/utils";
import { artUrl } from "../areas/art/stamps";
import { typing } from "../areas/shared/canvas/CanvasViewport";
import { AiMenu, AiSection } from "./Ai";
import {
  GameSection,
  LayoutSection,
  ShapeSection,
  TextSection,
  VersionsSection,
} from "./DesignInspector";
import {
  DesignBar,
  DesignExport,
  GamePicker,
  SizesPanel,
  useFormat,
  useFormats,
} from "./DesignPanels";
import { CanvasDialog, ExportDialog, ResizeDialog } from "./Dialogs";
import { isDesign, layout, MAIN_VIEW, route, type View, versionCount } from "./design";
import {
  gameLayer,
  type Pt,
  paintLayer,
  pictureLayer,
  SHAPE_NAMES,
  shapeLayer,
  textLayer,
  transformOps,
} from "./doc";
import { PictureEngine, type Selection } from "./engine/engine";
import type { Mode, StrokeKind, StrokePoint, StrokeTarget } from "./engine/protocol";
import { Inspector } from "./Inspector";
import { LayersPanel } from "./LayersPanel";
import { type Rect, Stage, type StageActions } from "./Stage";
import {
  DEFAULT_SETTINGS,
  PAINT_TOOLS,
  SELECT_TOOLS,
  TOOL_BY_KEY,
  TOOLS,
  type Tool,
  type ToolSettings,
  toolInfo,
} from "./tools";
import { type PictureKit, type TileChange, usePicture } from "./usePicture";

/** Tool settings, kept while the app is open. */
let kept: { tool: Tool; settings: ToolSettings } = { tool: "move", settings: DEFAULT_SETTINGS };

const stemOf = (p: string) => fileName(p).replace(/\.[^.]+$/, "");

/**
 * Where a paint, fill or gradient goes (the layers it changes; fills use the first), the layer
 * that becomes active, and the ops that make room for it with the document they make.
 */
type Target = { active: PicLayer; targets: StrokeTarget[]; before: PicOp[]; doc: PicDoc };

const one = (
  l: PicLayer,
  mask: boolean,
  kind: StrokeKind,
  before: PicOp[],
  doc: PicDoc,
): Target => ({ active: l, targets: [{ layer: l.id, mask, kind }], before, doc });

/**
 * Flat painting (an embedded editor): paint goes on a painted layer on top; erase and bring back
 * change every shown layer at once (pictures through their masks, painted layers rubbed out).
 */
export function flatTarget(doc: PicDoc, want: "paint" | "erase" | "restore"): Target | string {
  const top = doc.layers[doc.layers.length - 1];
  if (want === "paint") {
    if (top && top.source.kind === "paint" && !top.hidden && !top.locked)
      return one(top, false, "paint", [], doc);
    const nl = paintLayer(doc);
    return one(nl, false, "paint", [{ op: "addLayer", layer: nl }], {
      ...doc,
      layers: [...doc.layers, nl],
    });
  }
  const before: PicOp[] = [];
  const targets: StrokeTarget[] = [];
  const layers = doc.layers.map((l) => {
    if (l.hidden || l.locked || l.source.kind === "adjust") return l;
    if (l.source.kind === "paint") {
      targets.push({ layer: l.id, mask: false, kind: "erase" });
      return l;
    }
    targets.push({ layer: l.id, mask: true, kind: want });
    if (l.mask) return l;
    const mask = { tiles: {}, off: false };
    before.push({ op: "set", layer: l.id, path: "mask", value: mask });
    return { ...l, mask };
  });
  const first = layers.find((l) => l.id === targets[targets.length - 1]?.layer);
  if (!first) return "Nothing here can be changed";
  return { active: first, targets, before, doc: before.length ? { ...doc, layers } : doc };
}

/** What an embedded editor's own controls get (plan `studio-content`, embedded size). */
export interface EmbedApi {
  kit: PictureKit;
  engine: PictureEngine;
  doc: PicDoc;
  selection: Selection;
  tool: Tool;
  setTool: (t: Tool) => void;
  /** The crop box while cropping, and applying it (answers the cropped picture, once kept). */
  crop: Rect | null;
  applyCrop: () => Promise<PicState | null>;
  /** Saves the picture in place, or with a name as a new picture beside it (answers once done). */
  save: (name?: string) => Promise<void>;
  settings: ToolSettings;
  setSettings: (s: Partial<ToolSettings>) => void;
}

/**
 * The picture editor mounted inside another tool: only the tools that tool needs, its own
 * controls in the bar, no layers or inspector panel.
 */
export interface PictureEmbed {
  /** The tools on the rail, in order (none = view only, no rail). */
  tools: Tool[];
  /** The picture acts as one (see `flatTarget`). */
  flat?: boolean;
  /** The tool's own controls, at the bar's end (instead of the menus and saving). */
  bar: (api: EmbedApi) => ReactNode;
  /** A panel on the right (instead of layers and inspector). */
  side?: ReactNode;
  /**
   * The rail floats over the canvas, top left, after `lead` (the host's own tools), instead of
   * standing beside it.
   */
  float?: { lead?: ReactNode };
  /** The tool in use, set by the host (it changes with it). */
  tool?: Tool;
  /** No tool rail: the host picks the tool (`tool`) with its own buttons. */
  noRail?: boolean;
  /** Fewer settings for each tool (a quick editor): brush size and opacity, crop by shape. */
  simple?: boolean;
  /** Under the canvas, across its width (a quick editor's own controls). */
  foot?: (api: EmbedApi) => ReactNode;
  /** Shown under and over the picture, in its pixels (what surrounds it where it is used). */
  under?: (doc: PicDoc) => ReactNode;
  over?: (doc: PicDoc) => ReactNode;
}

/**
 * The picture editor (plan `studio-content`): layers, selections, move/size/turn, paint, live
 * adjustments and filters, crop and canvas, history, save and export. The picture is a layered
 * document the engine keeps; the original pixels are never changed.
 */
export function PictureEditor({
  project,
  image,
  editable: canEdit = true,
  asked,
  info,
  overlay,
  extra,
  title,
  embed,
  marks,
  onSaved,
  onMeasured,
}: {
  project: string;
  image: string;
  editable?: boolean;
  /** The size the art request asks for (crop and resize offer it). */
  asked?: [number, number] | null;
  /** A read-out bottom right of the canvas. */
  info?: ReactNode;
  /** More floating things over the canvas (comments), given the picture's box on screen. */
  overlay?:
    | ((stage: { box: () => HTMLElement | null; size: [number, number] }) => ReactNode)
    | undefined;
  /** More buttons in the bar (compare). */
  extra?: ReactNode;
  /** First in the bar: the work's name (Studio). */
  title?: ReactNode;
  /** Mounted inside another tool (Characters › Pieces, UI kit › Slices). */
  embed?: PictureEmbed;
  /** More marks over the picture, in its pixels (a mode's guides). */
  marks?: (px: number) => ReactNode;
  /** A Save as made a new picture. */
  onSaved?: (image: string) => void;
  /** The picture's size as it stands. */
  onMeasured?: (size: [number, number]) => void;
}) {
  const kit = usePicture(project, image);
  /** The document itself (the main canvas, every version and size). */
  const doc = kit.doc;
  // Design mode: the size, versions and language shown, and the design as laid out for them.
  const [view, setView] = useState<View>(MAIN_VIEW);
  const design = Boolean(doc && isDesign(doc));
  const format = useFormat(doc?.format);
  const shown = useMemo(() => (doc && design ? layout(doc, view) : doc), [doc, design, view]);
  const [sideTab, setSideTab] = useState<"layers" | "sizes">("layers");
  const [gamePick, setGamePick] = useState<{ replace: string | null } | null>(null);
  const [engine, setEngine] = useState<PictureEngine | null>(null);
  const allowed = embed?.tools;
  const home: Tool = embed?.tool ?? (allowed ? (allowed[0] ?? "move") : "move");
  const [tool, setToolRaw] = useState<Tool>(allowed ? home : kept.tool);
  const [settings, setSettingsRaw] = useState<ToolSettings>(kept.settings);
  const [activeId, setActive] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [cropAspect, setCropAspect] = useState<number | null>(null);
  const [cloneFrom, setCloneFrom] = useState<Pt | null>(null);
  const [comparing, setComparing] = useState(false);
  const [dialog, setDialog] = useState<"canvas" | "resize" | "export" | null>(null);
  const [naming, setNaming] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const stageBox = useRef<HTMLElement | null>(null);
  const editable = canEdit && Boolean(kit.state) && !kit.state?.blocked;

  const embedded = Boolean(embed);
  const setTool = useCallback(
    (t: Tool) => {
      if (!embedded) kept = { ...kept, tool: t };
      setToolRaw(t);
    },
    [embedded],
  );
  const hostTool = embed?.tool;
  useEffect(() => {
    if (hostTool) setToolRaw(hostTool);
  }, [hostTool]);
  const setSettings = useCallback((s: Partial<ToolSettings>) => {
    setSettingsRaw((old) => {
      const next = { ...old, ...s };
      kept = { ...kept, settings: next };
      return next;
    });
  }, []);
  const setBrush = (b: Partial<ToolSettings["brush"]>) =>
    setSettings({ brush: { ...settings.brush, ...b } });

  // The engine lives as long as the editor.
  useEffect(() => {
    const e = new PictureEngine();
    setEngine(e);
    (globalThis as { __mosimPicture?: unknown }).__mosimPicture = { engine: e };
    return () => e.destroy();
  }, []);
  useEffect(() => {
    if (engine && shown) engine.setDoc(shown, kit.urls);
  }, [engine, shown, kit.urls]);

  /** Edits made on what's shown, sent where they belong (the version, language or size). */
  const applyV = useCallback(
    (ops: PicOp[], label?: string) => kit.apply(design && doc ? route(ops, doc, view) : ops, label),
    [kit.apply, design, doc, view],
  );
  const showV = useCallback(
    (ops: PicOp[] | null) => kit.show(ops && design && doc ? route(ops, doc, view) : ops),
    [kit.show, design, doc, view],
  );

  const docW = doc?.width;
  const docH = doc?.height;
  useEffect(() => {
    if (docW && docH) onMeasured?.([docW, docH]);
  }, [docW, docH, onMeasured]);

  /** The active layer as shown, and as the document keeps it. */
  const active = useMemo(
    () =>
      shown?.layers.find((l) => l.id === activeId) ??
      shown?.layers[shown.layers.length - 1] ??
      null,
    [shown, activeId],
  );
  const activeMain = useMemo(
    () => doc?.layers.find((l) => l.id === active?.id) ?? null,
    [doc, active],
  );

  // A new picture: nothing selected, the top layer active.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset per picture
  useEffect(() => {
    setActive(null);
    setCrop(null);
    setCloneFrom(null);
    setView(MAIN_VIEW);
    engine?.select({ op: "none" });
  }, [image]);

  // Crop starts over the whole picture.
  useEffect(() => {
    if (tool === "crop" && doc) setCrop((c) => c ?? { x: 0, y: 0, w: doc.width, h: doc.height });
    if (tool !== "crop") setCrop(null);
  }, [tool, doc]);

  // ---- Tiles back from the engine -----------------------------------------------------------------

  const pending = useRef<{ before: PicOp[]; label: string } | null>(null);
  const keep = useCallback(
    (sets: TileChange[], before: PicOp[] = [], label?: string) =>
      void kit.keepTiles(sets, before, label),
    [kit.keepTiles],
  );
  useEffect(() => {
    if (!engine) return;
    engine.events = {
      onStrokeTiles: (sets) => {
        const p = pending.current;
        pending.current = null;
        keep(sets, p?.before ?? [], p?.label);
      },
      onSelection: setSelection,
      onError: (m) => toast.error(m),
      // The measured numbers (open time, brush latency, memory), for checks from outside.
      onStats: (stats) => {
        (globalThis as { __mosimPicture?: object }).__mosimPicture = { engine, stats };
      },
    };
  }, [engine, keep]);

  // ---- Where painting goes ------------------------------------------------------------------------

  const target = (want: "paint" | "erase" | "restore" | "clone" | "fill"): Target | string => {
    if (!doc) return "The picture is still opening";
    if (embed?.flat && (want === "paint" || want === "erase" || want === "restore"))
      return flatTarget(doc, want);
    const l = activeMain;
    if (!l) return "Pick a layer first";
    if (l.locked) return `${l.name} is locked`;
    if (l.hidden) return `${l.name} is hidden`;
    const withMask = (kind: StrokeKind): Target => {
      if (l.mask) return one(l, true, kind, [], doc);
      const mask = { tiles: {}, off: false };
      const next = { ...doc, layers: doc.layers.map((x) => (x.id === l.id ? { ...x, mask } : x)) };
      return one(
        next.layers.find((x) => x.id === l.id) as PicLayer,
        true,
        kind,
        [{ op: "set", layer: l.id, path: "mask", value: mask }],
        next,
      );
    };
    const kind = l.source.kind;
    if (want === "erase") {
      return kind === "paint" ? one(l, false, "erase", [], doc) : withMask("erase");
    }
    if (want === "restore") {
      if (kind === "paint") return "Bring back paints a picture's or an adjustment's mask";
      return withMask("restore");
    }
    const paintKind = want === "fill" ? "paint" : want;
    if (kind === "paint") return one(l, false, paintKind, [], doc);
    if (kind === "adjust") return withMask("restore");
    // A picture (or words, a shape, a game render) is never painted on: a painted layer goes
    // above it.
    const nl = paintLayer(doc);
    const at = doc.layers.indexOf(l) + 1;
    const layers = [...doc.layers];
    layers.splice(at, 0, nl);
    return one(nl, false, paintKind, [{ op: "addLayer", layer: nl, index: at }], {
      ...doc,
      layers,
    });
  };

  /** Shows a target's document at once (so the engine has its layer before the stroke). */
  const prepare = (t: Target) => {
    if (t.doc !== doc && engine) {
      engine.setDoc(design ? layout(t.doc, view) : t.doc, kit.urls);
      kit.show(t.doc);
      setActive(t.active.id);
    }
  };

  const strokeRef = useRef<{ t: Target; offset?: [number, number] } | null>(null);

  const actions: StageActions = {
    transform: (l: PicLayer, tr: LayerTransform, done: boolean) => {
      let ops = transformOps(l, tr);
      const boxed = l.source.kind === "text" || l.source.kind === "shape";
      if (boxed && (tr.scaleX !== l.transform.scaleX || tr.scaleY !== l.transform.scaleY)) {
        // Words and shapes get a bigger box, not bigger pixels.
        const w = Math.max(1, Math.round((l.width * tr.scaleX) / l.transform.scaleX));
        const h = Math.max(1, Math.round((l.height * tr.scaleY) / l.transform.scaleY));
        ops = [
          ...transformOps(l, { ...tr, scaleX: l.transform.scaleX, scaleY: l.transform.scaleY }),
          { op: "set", layer: l.id, path: "width", value: w },
          { op: "set", layer: l.id, path: "height", value: h },
        ];
      }
      if (done) {
        if (ops.length) void applyV(ops, `Move ${l.name}`);
        else showV(null);
      } else showV(ops);
    },
    place: (what, from, to) => {
      if (!doc || !shown || !editable) return;
      // Where the view's point is on the main canvas (the design scales round the middle).
      const k = Math.min(shown.width / doc.width, shown.height / doc.height);
      const toMain = (p: Pt): Pt => [
        doc.width / 2 + (p[0] - shown.width / 2) / k,
        doc.height / 2 + (p[1] - shown.height / 2) / k,
      ];
      const a = toMain(from);
      const b = toMain(to);
      const click = from[0] === to[0] && from[1] === to[1];
      let l: PicLayer;
      if (what === "text") {
        l = textLayer(doc, "Your words", a);
        if (!click) {
          const w = Math.max(8, Math.abs(b[0] - a[0]));
          const h = Math.max(8, Math.abs(b[1] - a[1]));
          l.width = Math.round(w);
          l.height = Math.round(h);
          l.transform = { ...l.transform, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 };
          if (l.source.kind === "text")
            l.source = {
              ...l.source,
              size: Math.max(6, Math.round(Math.min(h / 1.3, l.source.size * 2))),
            };
        }
      } else {
        const kind = settings.shape;
        const color = settings.brush.color;
        if (kind === "line" || kind === "arrow") {
          const end: Pt = click ? [a[0] + Math.min(doc.width, doc.height) / 4, a[1]] : b;
          const len = Math.max(4, Math.hypot(end[0] - a[0], end[1] - a[1]));
          l = shapeLayer(doc, kind, { x: 0, y: 0, w: len, h: 1 }, color);
          const sw = l.source.kind === "shape" ? l.source.strokeWidth : 4;
          l.height = Math.max(4, Math.round(sw * 4));
          l.transform = {
            ...l.transform,
            x: (a[0] + end[0]) / 2,
            y: (a[1] + end[1]) / 2,
            rotate: (Math.atan2(end[1] - a[1], end[0] - a[0]) * 180) / Math.PI,
          };
        } else {
          const side = Math.min(doc.width, doc.height) * 0.3;
          const box = click
            ? { x: a[0] - side / 2, y: a[1] - side / 2, w: side, h: side }
            : {
                x: Math.min(a[0], b[0]),
                y: Math.min(a[1], b[1]),
                w: Math.abs(b[0] - a[0]),
                h: Math.abs(b[1] - a[1]),
              };
          l = shapeLayer(doc, kind, box, color);
        }
      }
      const at = activeMain ? doc.layers.indexOf(activeMain) + 1 : doc.layers.length;
      void kit.apply([{ op: "addLayer", layer: l, index: at }], `Add ${l.name}`);
      setActive(l.id);
      setTool(home);
    },
    pickLayer: (x, y) => {
      if (!engine) return;
      void engine.ask<"hit">({ t: "hit", x, y }).then((r) => r.layer && setActive(r.layer));
    },
    select: (op) => engine?.select(op),
    strokeStart: (pt: StrokePoint) => {
      if (!engine || !editable) return false;
      const want = tool === "brush" ? "paint" : (tool as "erase" | "restore" | "clone");
      const t = target(tool === "eraser" ? "erase" : want);
      if (typeof t === "string") {
        toast.error(t);
        return false;
      }
      let offset: [number, number] | undefined;
      if (t.targets.some((x) => x.kind === "clone")) {
        if (!cloneFrom) {
          toast.error("Alt-click where to copy from first");
          return false;
        }
        offset = [cloneFrom[0] - pt.x, cloneFrom[1] - pt.y];
      }
      prepare(t);
      const on = t.targets.length > 1 ? "the picture" : t.active.name;
      pending.current = { before: t.before, label: `${toolInfo(tool).name} on ${on}` };
      strokeRef.current = { t, ...(offset ? { offset } : {}) };
      engine.stroke("start", t.targets, settings.brush, [pt], offset);
      return true;
    },
    strokeMove: (pts) => {
      const s = strokeRef.current;
      if (!engine || !s) return;
      engine.stroke("move", s.t.targets, settings.brush, pts);
    },
    strokeEnd: (pts) => {
      const s = strokeRef.current;
      strokeRef.current = null;
      if (!engine || !s) return;
      engine.stroke("end", s.t.targets, settings.brush, pts);
    },
    click: (x, y, alt) => {
      if (!engine) return;
      if (tool === "clone" && alt) {
        setCloneFrom([x, y]);
        return;
      }
      if (tool === "pick" || alt) {
        void engine
          .ask<"pick">({ t: "pick", x, y })
          .then((r) => r.color && setBrush({ color: r.color }));
        return;
      }
      if (tool === "fill" && editable) {
        const t = target("fill");
        if (typeof t === "string") {
          toast.error(t);
          return;
        }
        prepare(t);
        const g = t.targets[0] as StrokeTarget;
        void engine
          .ask<"tiles">({
            t: "fill",
            layer: g.layer,
            mask: g.mask,
            x,
            y,
            tolerance: settings.tolerance,
            color: settings.brush.color,
            opacity: settings.brush.opacity,
          })
          .then((r) =>
            keep(
              [{ layer: g.layer, mask: g.mask, tiles: r.tiles }],
              t.before,
              `Fill on ${t.active.name}`,
            ),
          )
          .catch((e) => toast.error((e as Error).message));
      }
    },
    gradient: (from, to) => {
      if (!engine || !editable) return;
      const t = target("fill");
      if (typeof t === "string") {
        toast.error(t);
        return;
      }
      prepare(t);
      const g = t.targets[0] as StrokeTarget;
      void engine
        .ask<"tiles">({
          t: "gradient",
          layer: g.layer,
          mask: g.mask,
          from,
          to,
          colors: [settings.brush.color, settings.back],
          opacity: settings.brush.opacity,
        })
        .then((r) =>
          keep(
            [{ layer: g.layer, mask: g.mask, tiles: r.tiles }],
            t.before,
            `Gradient on ${t.active.name}`,
          ),
        )
        .catch((e) => toast.error((e as Error).message));
    },
  };

  // ---- Commands -----------------------------------------------------------------------------------

  const applyCrop = async (): Promise<PicState | null> => {
    if (!crop || !doc) return null;
    const whole = crop.x === 0 && crop.y === 0 && crop.w === doc.width && crop.h === doc.height;
    // An editor that starts on crop stays on it (a fresh box); others go back to their first tool.
    if (home !== "crop") setTool(home);
    setCrop(null);
    if (whole) return null;
    return kit.apply(
      [{ op: "canvas", width: crop.w, height: crop.h, dx: -crop.x, dy: -crop.y }],
      `Crop to ${crop.w}×${crop.h}`,
    );
  };

  const toLayer = (cut: boolean) => {
    if (!engine || !doc || !active || !selection) return;
    const l = active;
    void engine
      .ask<"tiles">({ t: "fromSelection", layer: l.id, cut })
      .then((r) => {
        const nl = { ...paintLayer(doc, `${l.name} part`) };
        const at = doc.layers.indexOf(l) + 1;
        const sets: TileChange[] = [{ layer: nl.id, mask: false, tiles: r.tiles }];
        if (r.base) sets.push({ layer: l.id, mask: l.source.kind !== "paint", tiles: r.base });
        keep(
          sets,
          [{ op: "addLayer", layer: nl, index: at }],
          cut ? "Cut to a new layer" : "Copy to a new layer",
        );
        setActive(nl.id);
      })
      .catch((e) => toast.error((e as Error).message));
  };

  const clearSelected = () => {
    if (!engine || !active || !selection || !editable || active.locked) return;
    const l = active;
    const mask = l.source.kind !== "paint";
    void engine
      .ask<"tiles">({ t: "clearSelected", layer: l.id, mask })
      .then((r) => keep([{ layer: l.id, mask, tiles: r.tiles }], [], `Clear on ${l.name}`))
      .catch((e) => toast.error((e as Error).message));
  };

  const maskFromSelection = () => {
    if (!engine || !active) return;
    const l = active;
    void engine
      .ask<"tiles">({ t: "selectionToMask", layer: l.id })
      .then((r) => keep([{ layer: l.id, mask: true, tiles: r.tiles }], [], `Mask on ${l.name}`))
      .catch((e) => toast.error((e as Error).message));
  };

  const trim = () => {
    if (!engine) return;
    void engine.ask<"trim">({ t: "trim" }).then((r) => {
      if (!r.box) {
        toast.error("Nothing is drawn to trim to");
        return;
      }
      void kit.apply(
        [{ op: "canvas", width: r.box.w, height: r.box.h, dx: -r.box.x, dy: -r.box.y }],
        "Trim",
      );
    });
  };

  const addPicture = async (f: File) => {
    if (!doc) return;
    try {
      const bmp = await createImageBitmap(f);
      let png: Blob = f;
      if (f.type !== "image/png") {
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        c.getContext("2d")?.drawImage(bmp, 0, 0);
        png = await c.convertToBlob({ type: "image/png" });
      }
      const hash = await kit.putPng(png);
      const l = pictureLayer(
        doc,
        `blob:${hash}`,
        f.name.replace(/\.[^.]+$/, ""),
        bmp.width,
        bmp.height,
      );
      const k = Math.min(1, doc.width / bmp.width, doc.height / bmp.height);
      l.transform = { ...l.transform, scaleX: k, scaleY: k };
      const at = activeMain ? doc.layers.indexOf(activeMain) + 1 : doc.layers.length;
      await kit.apply([{ op: "addLayer", layer: l, index: at }], `Add ${l.name}`);
      setActive(l.id);
      bmp.close();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  /** A game render picked: a new layer, or the active game layer shows it instead. */
  const pickGame = (shot: string, name: string, w: number, h: number) => {
    if (!doc) return;
    const swap = gamePick?.replace ? doc.layers.find((l) => l.id === gamePick.replace) : null;
    if (swap) {
      const k = (swap.width * swap.transform.scaleX) / w;
      void applyV(
        [
          { op: "set", layer: swap.id, path: "source", value: { kind: "game", shot } },
          { op: "set", layer: swap.id, path: "width", value: w },
          { op: "set", layer: swap.id, path: "height", value: h },
          { op: "set", layer: swap.id, path: "transform.scaleX", value: k },
          { op: "set", layer: swap.id, path: "transform.scaleY", value: k },
        ],
        `${swap.name} shows ${name}`,
      );
      return;
    }
    const l = gameLayer(doc, shot, name, w, h);
    const at = activeMain ? doc.layers.indexOf(activeMain) + 1 : doc.layers.length;
    void kit.apply([{ op: "addLayer", layer: l, index: at }], `Add ${name}`);
    setActive(l.id);
  };

  /** Makes a picture a design for a format: its other sizes join as artboards. */
  const makeDesign = (formatId: string) => {
    const f = allFormats.find((x) => x.id === formatId);
    if (!doc || !f) return;
    const have = new Set([
      `${doc.width}x${doc.height}`,
      ...doc.boards.map((b) => `${b.width}x${b.height}`),
    ]);
    const ids = new Set(doc.boards.map((b) => b.id));
    const ops: PicOp[] = [{ op: "settings", format: f.id }];
    for (const sz of f.sizes) {
      if (have.has(`${sz.width}x${sz.height}`) || ids.has(sz.id)) continue;
      have.add(`${sz.width}x${sz.height}`);
      ops.push({
        op: "addBoard",
        board: { id: sz.id, name: sz.name, width: sz.width, height: sz.height, patches: {} },
      });
    }
    void kit.apply(ops, `Design for ${f.name}`);
    setSideTab("sizes");
  };
  const allFormats = useFormats();

  const save = async (name?: string) => {
    if (!engine || !doc) return;
    try {
      // A design's picture is its main size, first versions, main language.
      const { blob } = design
        ? await engine.ask<"export">({ t: "exportDoc", doc, scale: 1, type: "image/png" })
        : await engine.ask<"export">({ t: "export", scale: 1, type: "image/png" });
      const made = await kit.save(blob, name);
      if (!made) return;
      setNaming(null);
      toast.success(name ? `Saved as ${fileName(made)}` : "Saved");
      if (made !== image) onSaved?.(made);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  useUndoKeys({
    undo: () => kit.undo(),
    redo: () => kit.redo(),
    canUndo: Boolean(kit.state?.steps.length),
    canRedo: Boolean(kit.state?.redo.length),
  });

  // Keys: tools, colors, brush size, selection, crop, save.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      // A view-only mount (no tools) leaves the keys to the tool it sits in.
      if (typing(e.target) || !engine || allowed?.length === 0) return;
      const k = e.key.toLowerCase();
      const mod = e.metaKey || e.ctrlKey;
      let done = true;
      if (embedded && mod && (k === "s" || k === "j")) done = false;
      else if (mod && k === "s") {
        if (e.shiftKey) setNaming(stemOf(image));
        else if (doc?.unsaved && !kit.busy) void save();
      } else if (mod && k === "a") engine.select({ op: "all" });
      else if (mod && k === "d") engine.select({ op: "none" });
      else if (mod && e.shiftKey && k === "i") engine.select({ op: "invert" });
      else if (mod && k === "j") toLayer(e.shiftKey);
      else if (mod || e.altKey) done = false;
      else if (k === "escape") {
        if (tool === "crop" && home !== "crop") setTool(home);
        else if (selection) engine.select({ op: "none" });
        else done = false;
      } else if (k === "enter" && tool === "crop") void applyCrop();
      else if ((k === "backspace" || k === "delete") && selection) clearSelected();
      else if (k === "x")
        setSettings({
          back: settings.brush.color,
          brush: { ...settings.brush, color: settings.back },
        });
      else if (k === "[") setBrush({ size: Math.max(1, Math.round(settings.brush.size / 1.25)) });
      else if (k === "]")
        setBrush({ size: Math.min(1000, Math.round(settings.brush.size * 1.25)) });
      else if (
        TOOL_BY_KEY.has(k) &&
        !e.shiftKey &&
        (!allowed || allowed.includes(TOOL_BY_KEY.get(k) as Tool))
      )
        setTool(TOOL_BY_KEY.get(k) as Tool);
      else done = false;
      if (done) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  });

  // The rail: every tool, or an embedded editor's own (dividers only between what's left).
  const rail = allowed
    ? TOOLS.filter((t, i, all) => {
        if (t) return allowed.includes(t.id);
        const before = all.slice(0, i).some((x) => x && allowed.includes(x.id));
        const nextGroup = all.slice(i + 1);
        const end = nextGroup.indexOf(null);
        const after = (end < 0 ? nextGroup : nextGroup.slice(0, end)).some(
          (x) => x && allowed.includes(x.id),
        );
        return before && after;
      })
    : TOOLS;
  // Cropping and canvas changes are the main size's; other sizes are laid out from it.
  const onBoard = view.board !== null && design;
  const railShown = onBoard ? rail.filter((t) => t?.id !== "crop") : rail;

  const floating = Boolean(embed?.float);
  const railTools = (
    <>
      {railShown.map((t, i) =>
        t ? (
          <IconButton
            key={t.id}
            icon={t.icon}
            label={`${t.name} — ${t.tip}`}
            shortcut={t.key}
            tooltipSide="right"
            active={tool === t.id}
            disabled={!editable && t.id !== "move" && t.id !== "pick"}
            onClick={() => setTool(t.id)}
          />
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: dividers have no identity
          <span key={i} className="my-1 h-px w-5 bg-line" />
        ),
      )}
      {floating ? null : <span className="flex-1" />}
      {railShown.some(
        (t) => t?.id === "brush" || t?.id === "fill" || t?.id === "gradient" || t?.id === "shape",
      ) ? (
        <Colors settings={settings} setSettings={setSettings} />
      ) : null}
    </>
  );

  if (kit.error) {
    return (
      <EmptyState art="brush" title="Can't open this picture">
        {kit.error}
      </EmptyState>
    );
  }
  if (!doc || !shown || !engine || !kit.state) {
    return (
      <div className="grid flex-1 place-items-center">
        <Spinner />
      </div>
    );
  }

  const st = kit.state;
  const imageItems: (MenuItem | "separator")[] = [
    { label: "Add picture…", onSelect: () => file.current?.click() },
    { label: "Add from the game…", onSelect: () => setGamePick({ replace: null }) },
    "separator",
    { label: "Canvas size…", disabled: onBoard, onSelect: () => setDialog("canvas") },
    { label: "Resize…", disabled: onBoard, onSelect: () => setDialog("resize") },
    { label: "Trim see-through edges", disabled: onBoard, onSelect: trim },
    "separator",
    {
      label: "Turn left",
      disabled: onBoard,
      onSelect: () => void kit.apply([{ op: "turn", by: -90 }], "Turn left"),
    },
    {
      label: "Turn right",
      disabled: onBoard,
      onSelect: () => void kit.apply([{ op: "turn", by: 90 }], "Turn right"),
    },
    {
      label: "Flip across",
      disabled: onBoard,
      onSelect: () => void kit.apply([{ op: "flip", axis: "x" }], "Flip across"),
    },
    {
      label: "Flip upside down",
      disabled: onBoard,
      onSelect: () => void kit.apply([{ op: "flip", axis: "y" }], "Flip upside down"),
    },
    "separator",
    {
      label: "See-through background",
      checked: !doc.background,
      onSelect: () =>
        void kit.apply([{ op: "settings", background: "" }], "See-through background"),
    },
    {
      label: "White background",
      checked: doc.background === "#ffffff",
      onSelect: () =>
        void kit.apply([{ op: "settings", background: "#ffffff" }], "White background"),
    },
    {
      label: "Black background",
      checked: doc.background === "#000000",
      onSelect: () =>
        void kit.apply([{ op: "settings", background: "#000000" }], "Black background"),
    },
    {
      label: "Hard pixels (pixel art)",
      checked: !doc.smooth,
      onSelect: () => void kit.apply([{ op: "settings", smooth: !doc.smooth }], "Pixel art"),
    },
    ...(editable && !embed && allFormats.length
      ? [
          "separator" as const,
          ...allFormats.map((f) => ({
            label: `Every size for ${f.name}`,
            checked: doc.format === f.id,
            onSelect: () => makeDesign(f.id),
          })),
        ]
      : []),
  ];
  const sizeCount = 1 + doc.boards.length;
  const exportCount = sizeCount * versionCount(doc);
  const selectItems: (MenuItem | "separator")[] = [
    { label: "All", shortcut: "Mod+A", onSelect: () => engine.select({ op: "all" }) },
    {
      label: "None",
      shortcut: "Mod+D",
      disabled: !selection,
      onSelect: () => engine.select({ op: "none" }),
    },
    { label: "Invert", shortcut: "Shift+Mod+I", onSelect: () => engine.select({ op: "invert" }) },
    "separator",
    {
      label: "Grow 4 px",
      disabled: !selection,
      onSelect: () => engine.select({ op: "grow", by: 4 }),
    },
    {
      label: "Shrink 4 px",
      disabled: !selection,
      onSelect: () => engine.select({ op: "grow", by: -4 }),
    },
    {
      label: "Soften edge 4 px",
      disabled: !selection,
      onSelect: () => engine.select({ op: "feather", by: 4 }),
    },
    "separator",
    {
      label: "Crop to selection",
      disabled: !selection,
      onSelect: () => {
        if (!selection) return;
        const b = selection.box;
        const r = { x: Math.floor(b.x), y: Math.floor(b.y), w: Math.ceil(b.w), h: Math.ceil(b.h) };
        void kit.apply(
          [{ op: "canvas", width: r.w, height: r.h, dx: -r.x, dy: -r.y }],
          "Crop to selection",
        );
      },
    },
    {
      label: "Copy to a new layer",
      shortcut: "Mod+J",
      disabled: !selection || !editable,
      onSelect: () => toLayer(false),
    },
    {
      label: "Cut to a new layer",
      shortcut: "Shift+Mod+J",
      disabled: !selection || !editable,
      onSelect: () => toLayer(true),
    },
    {
      label: "Clear selected",
      shortcut: "Delete",
      disabled: !selection || !editable,
      onSelect: clearSelected,
    },
  ];

  const embedApi: EmbedApi = {
    kit,
    engine,
    doc,
    selection,
    tool,
    setTool,
    crop,
    applyCrop,
    save: (name) => save(name),
    settings,
    setSettings,
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        data-float
        className={cn(
          "flex min-w-0 shrink-0 items-center gap-1 [&>*]:shrink-0",
          floating
            ? "absolute top-3 left-16 z-30 max-w-[calc(100%-5rem)] overflow-x-auto rounded-[var(--radius-card)] border border-line-2 bg-surface p-1 shadow-float [scrollbar-width:none]"
            : "h-10 border-b border-line px-2",
        )}
      >
        {title}
        {railShown.length === 0 ? (
          <span className="flex-1" />
        ) : (
          <ToolOptions
            tool={tool}
            settings={settings}
            setSettings={setSettings}
            setBrush={setBrush}
            inPanel={!embed}
            crop={crop}
            setCrop={setCrop}
            cropAspect={cropAspect}
            setCropAspect={setCropAspect}
            asked={asked ?? null}
            doc={doc}
            onApplyCrop={() => void applyCrop()}
            onCancelCrop={() =>
              home === "crop" ? setCrop({ x: 0, y: 0, w: doc.width, h: doc.height }) : setTool(home)
            }
            hasSelection={Boolean(selection)}
            onDeselect={() => engine.select({ op: "none" })}
            simple={embed?.simple ?? false}
          />
        )}
        {st.blocked && railShown.length ? (
          <span className="text-2xs text-faint">Can't change it now: {st.blocked}</span>
        ) : null}
        {extra}
        {embed ? (
          embed.bar(embedApi)
        ) : (
          <>
            <History
              steps={st.steps}
              redo={st.redo}
              onJump={(n) => (n < 0 ? kit.undo(-n) : kit.redo(n))}
            />
            <IconButton
              icon={EyeIcon}
              label="Hold to see the saved picture"
              active={comparing}
              onPointerDown={() => setComparing(true)}
              onPointerUp={() => setComparing(false)}
              onPointerLeave={() => setComparing(false)}
            />
            <AiMenu
              project={project}
              image={st.image}
              doc={doc}
              active={activeMain}
              selection={selection}
              engine={engine}
              editable={editable}
              jobs={st.jobs}
            />
            <Menu
              trigger={
                <Button size="sm" variant="ghost">
                  Image
                </Button>
              }
              items={imageItems}
            />
            <Menu
              trigger={
                <Button size="sm" variant="ghost">
                  Select
                </Button>
              }
              items={selectItems}
            />
            <Button size="sm" variant="ghost" icon={UploadIcon} onClick={() => setDialog("export")}>
              {design ? `Export ${exportCount}` : "Export"}
            </Button>
            {naming !== null ? (
              <span className="flex items-center gap-1">
                <Input
                  aria-label="New picture's name"
                  className="h-6 w-36 font-mono text-xs"
                  autoFocus
                  value={naming}
                  onChange={(e) => setNaming(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter" && naming.trim()) void save(naming.trim());
                    if (e.key === "Escape") setNaming(null);
                  }}
                />
                <Button size="sm" variant="ghost" onClick={() => setNaming(null)}>
                  Cancel
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  icon={CheckIcon}
                  loading={kit.busy}
                  disabled={!naming.trim()}
                  onClick={() => void save(naming.trim())}
                >
                  Save as
                </Button>
              </span>
            ) : (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!editable || kit.busy}
                  onClick={() => setNaming(stemOf(image))}
                >
                  Save as
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  icon={CheckIcon}
                  loading={kit.busy}
                  disabled={!editable || !doc.unsaved}
                  onClick={() => void save()}
                >
                  Save
                </Button>
              </>
            )}
          </>
        )}
      </div>
      <div className="flex min-h-0 flex-1">
        {railShown.length && !floating && !embed?.noRail ? (
          <div className="flex w-10 shrink-0 flex-col items-center gap-0.5 border-r border-line py-2">
            {railTools}
          </div>
        ) : null}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <section
            aria-label="Canvas"
            className="relative flex min-h-0 min-w-0 flex-1"
            onDragOver={(e) =>
              editable && e.dataTransfer.types.includes("Files") && e.preventDefault()
            }
            onDrop={(e) => {
              const f = [...e.dataTransfer.files].find((x) => x.type.startsWith("image/"));
              if (!f || !editable) return;
              e.preventDefault();
              void addPicture(f);
            }}
          >
            <Stage
              engine={engine}
              doc={shown}
              fitKey={`${image}|${shown.width}x${shown.height}`}
              active={railShown.length ? active : null}
              tool={tool}
              settings={settings}
              selection={selection}
              editable={editable}
              crop={crop}
              onCrop={setCrop}
              cropAspect={cropAspect}
              cloneFrom={cloneFrom}
              before={comparing ? artUrl(project, image) : null}
              actions={actions}
              info={info}
              marks={marks}
              palette={
                floating && railShown.length && !embed?.noRail ? (
                  <>
                    {embed?.float?.lead}
                    {embed?.float?.lead ? <span className="my-1 h-px w-5 bg-line" /> : null}
                    {railTools}
                  </>
                ) : undefined
              }
              under={embed?.under?.(shown)}
              over={embed?.over?.(shown)}
              overlay={overlay?.({
                box: () => stageBox.current,
                size: [shown.width, shown.height],
              })}
              onBox={(el) => {
                stageBox.current = el;
              }}
            />
          </section>
          {embed?.foot?.(embedApi)}
          {design && !embed ? (
            <DesignBar
              doc={doc}
              view={view}
              setView={setView}
              apply={(ops, label) => void kit.apply(ops, label)}
              format={format}
              editable={editable}
            />
          ) : null}
        </div>
        {embed ? (
          embed.side
        ) : (
          <Resizable
            as="aside"
            id="picture.side"
            edge="left"
            size={288}
            min={240}
            max={480}
            className="flex min-h-0 flex-col border-l border-line bg-surface"
          >
            <div className="flex max-h-[45%] min-h-32 flex-col border-b border-line">
              {design ? (
                <div className="flex h-8 shrink-0 items-end px-2">
                  <Tabs
                    size="sm"
                    value={sideTab}
                    onChange={setSideTab}
                    tabs={[
                      { value: "layers", label: "Layers" },
                      { value: "sizes", label: `Sizes · ${sizeCount}` },
                    ]}
                  />
                </div>
              ) : null}
              {design && sideTab === "sizes" ? (
                <SizesPanel
                  doc={doc}
                  view={view}
                  setView={setView}
                  apply={(ops, label) => void kit.apply(ops, label)}
                  format={format}
                  editable={editable}
                />
              ) : (
                <LayersPanel
                  doc={shown}
                  active={active?.id ?? null}
                  editable={editable}
                  onActive={setActive}
                  apply={(ops, label) => void applyV(ops, label)}
                  onAddPicture={() => file.current?.click()}
                  onAddGame={() => setGamePick({ replace: null })}
                  onAddText={() => {
                    const l = textLayer(doc);
                    const at = activeMain ? doc.layers.indexOf(activeMain) + 1 : doc.layers.length;
                    void kit.apply([{ op: "addLayer", layer: l, index: at }], "Add text");
                    setActive(l.id);
                  }}
                />
              )}
            </div>
            <Inspector
              doc={shown}
              layer={active}
              editable={editable}
              hasSelection={Boolean(selection)}
              apply={(ops, label) => void applyV(ops, label)}
              show={showV}
              onMaskFromSelection={maskFromSelection}
              tool={
                <BrushPanel
                  tool={tool}
                  settings={settings}
                  setSettings={setSettings}
                  setBrush={setBrush}
                />
              }
            >
              {active && editable !== undefined ? (
                <>
                  <AiSection
                    project={project}
                    image={st.image}
                    layer={active}
                    off={!editable || active.locked}
                  />
                  {active.source.kind === "text" ? (
                    <TextSection
                      layer={active}
                      doc={doc}
                      view={view}
                      off={!editable || active.locked}
                      apply={(ops, label) => void applyV(ops, label)}
                      show={showV}
                    />
                  ) : null}
                  {active.source.kind === "shape" ? (
                    <ShapeSection
                      layer={active}
                      off={!editable || active.locked}
                      apply={(ops, label) => void applyV(ops, label)}
                      show={showV}
                    />
                  ) : null}
                  {active.source.kind === "game" ? (
                    <GameSection
                      layer={active}
                      off={!editable || active.locked}
                      onChange={() => setGamePick({ replace: active.id })}
                    />
                  ) : null}
                  {design && active.source.kind !== "adjust" ? (
                    <LayoutSection
                      layer={active}
                      doc={doc}
                      view={view}
                      off={!editable || active.locked}
                      apply={(ops, label) => void kit.apply(ops, label)}
                    />
                  ) : null}
                  {design ? (
                    <VersionsSection
                      layer={active}
                      doc={doc}
                      view={view}
                      off={!editable || active.locked}
                      setView={setView}
                      apply={(ops, label) => void kit.apply(ops, label)}
                    />
                  ) : null}
                </>
              ) : null}
            </Inspector>
          </Resizable>
        )}
      </div>
      <input
        ref={file}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void addPicture(f);
        }}
      />
      <CanvasDialog
        doc={doc}
        open={dialog === "canvas"}
        onOpenChange={(o) => setDialog(o ? "canvas" : null)}
        apply={(ops, l) => void kit.apply(ops, l)}
      />
      <ResizeDialog
        doc={doc}
        open={dialog === "resize"}
        onOpenChange={(o) => setDialog(o ? "resize" : null)}
        apply={(ops, l) => void kit.apply(ops, l)}
        asked={asked}
      />
      {design ? (
        <DesignExport
          doc={doc}
          name={stemOf(image)}
          open={dialog === "export"}
          onOpenChange={(o) => setDialog(o ? "export" : null)}
          engine={engine}
          exportFiles={kit.exportFiles}
          format={format}
        />
      ) : (
        <ExportDialog
          doc={doc}
          name={stemOf(image)}
          open={dialog === "export"}
          onOpenChange={(o) => setDialog(o ? "export" : null)}
          engine={engine}
          exportFiles={kit.exportFiles}
        />
      )}
      <GamePicker
        open={gamePick !== null}
        onOpenChange={(o) => !o && setGamePick(null)}
        onPick={pickGame}
      />
    </div>
  );
}

/** The step list: jump back (or forward) to any step. */
function History({
  steps,
  redo,
  onJump,
}: {
  steps: string[];
  redo: string[];
  onJump: (by: number) => void;
}) {
  const all = ["Opened", ...steps, ...redo];
  const at = steps.length;
  return (
    <Popover
      align="end"
      trigger={
        <IconButton icon={HistoryIcon} label="History" disabled={!steps.length && !redo.length} />
      }
      className="w-60 p-1"
    >
      <div className="max-h-80 overflow-auto" data-scroll>
        {all.map((s, i) => (
          <button
            // biome-ignore lint/suspicious/noArrayIndexKey: steps are a list by position
            key={i}
            type="button"
            onClick={() => i !== at && onJump(i - at)}
            className={cn(
              "flex h-7 w-full items-center rounded-[var(--radius-small)] px-2 text-left text-xs",
              i === at
                ? "bg-selected text-fg"
                : i > at
                  ? "text-faint hover:bg-surface-3"
                  : "text-muted hover:bg-surface-3 hover:text-fg",
            )}
          >
            <span className="truncate">{s}</span>
          </button>
        ))}
      </div>
    </Popover>
  );
}

/** The paint color and the second color; click one to change it. */
function Colors({
  settings,
  setSettings,
}: {
  settings: ToolSettings;
  setSettings: (s: Partial<ToolSettings>) => void;
}) {
  return (
    <div className="relative mb-1 size-8">
      <input
        type="color"
        aria-label="Second color"
        title="Second color (X swaps)"
        value={settings.back}
        onChange={(e) => setSettings({ back: e.target.value })}
        className="absolute right-0 bottom-0 size-5 cursor-pointer rounded-[var(--radius-small)] border border-line-2 p-0"
      />
      <input
        type="color"
        aria-label="Paint color"
        title="Paint color"
        value={settings.brush.color}
        onChange={(e) => setSettings({ brush: { ...settings.brush, color: e.target.value } })}
        className="absolute top-0 left-0 size-5 cursor-pointer rounded-[var(--radius-small)] border border-line-2 p-0"
      />
    </div>
  );
}

const MODES: { value: Mode; label: string }[] = [
  { value: "replace", label: "New" },
  { value: "add", label: "Add" },
  { value: "subtract", label: "Take away" },
  { value: "intersect", label: "Overlap" },
];

/** The active tool's settings, in the bar above the canvas. */
function ToolOptions({
  tool,
  settings: s,
  setSettings,
  setBrush,
  inPanel,
  crop,
  setCrop,
  cropAspect,
  setCropAspect,
  asked,
  doc,
  onApplyCrop,
  onCancelCrop,
  hasSelection,
  onDeselect,
  simple,
}: {
  tool: Tool;
  settings: ToolSettings;
  setSettings: (s: Partial<ToolSettings>) => void;
  setBrush: (b: Partial<ToolSettings["brush"]>) => void;
  /** The brush settings sit in the side panel; the bar keeps only the name and tips. */
  inPanel: boolean;
  crop: Rect | null;
  setCrop: (r: Rect) => void;
  cropAspect: number | null;
  setCropAspect: (a: number | null) => void;
  asked: [number, number] | null;
  doc: PicDoc;
  onApplyCrop: () => void;
  onCancelCrop: () => void;
  hasSelection: boolean;
  onDeselect: () => void;
  simple: boolean;
}) {
  const num = (
    label: string,
    value: number,
    set: (v: number) => void,
    min: number,
    max: number,
    suffix?: string,
  ) => (
    <NumberField
      label={label}
      value={value}
      min={min}
      max={max}
      onCommit={set}
      className="w-24"
      {...(suffix ? { suffix } : {})}
    />
  );
  const name = <span className="pr-1 text-xs font-medium text-fg">{toolInfo(tool).name}</span>;
  if (SELECT_TOOLS.includes(tool)) {
    return (
      <div className="flex min-w-0 flex-1 !shrink items-center gap-2 overflow-x-auto [&>*]:shrink-0">
        {name}
        <Segmented
          size="sm"
          label="Selection mode"
          value={s.mode}
          options={MODES}
          onChange={(mode) => setSettings({ mode })}
        />
        {tool === "wand" ? (
          <>
            {num("Tolerance", s.tolerance, (tolerance) => setSettings({ tolerance }), 0, 255)}
            <span className="flex items-center gap-1.5 text-xs text-muted">
              <Switch
                label="Touching only"
                checked={s.contiguous}
                onChange={(contiguous) => setSettings({ contiguous })}
              />
              Touching only
            </span>
          </>
        ) : (
          num("Soft edge", s.feather, (feather) => setSettings({ feather }), 0, 200, "px")
        )}
        {hasSelection ? (
          <Button size="sm" variant="ghost" onClick={onDeselect}>
            Deselect
          </Button>
        ) : null}
      </div>
    );
  }
  if (tool === "crop" && crop) {
    const aspects: { label: string; value: number | null }[] = [
      { label: "Free", value: null },
      { label: "Square", value: 1 },
      { label: "Original", value: doc.width / doc.height },
      { label: "16:9", value: 16 / 9 },
      { label: "9:16", value: 9 / 16 },
      ...(asked ? [{ label: `Asked ${asked[0]}×${asked[1]}`, value: asked[0] / asked[1] }] : []),
    ];
    const fitAspect = (a: number | null) => {
      setCropAspect(a);
      if (!a) return;
      let w = crop.w;
      let h = w / a;
      if (h > doc.height) {
        h = doc.height;
        w = h * a;
      }
      if (w > doc.width) {
        w = doc.width;
        h = w / a;
      }
      setCrop({
        x: Math.round(Math.max(0, Math.min(doc.width - w, crop.x + (crop.w - w) / 2))),
        y: Math.round(Math.max(0, Math.min(doc.height - h, crop.y + (crop.h - h) / 2))),
        w: Math.round(w),
        h: Math.round(h),
      });
    };
    return (
      <div className="flex min-w-0 flex-1 !shrink items-center gap-2 overflow-x-auto [&>*]:shrink-0">
        {name}
        <Menu
          align="start"
          trigger={
            <Button size="sm" variant="outline">
              {aspects.find((a) => a.value === cropAspect)?.label ?? "Shape"}
            </Button>
          }
          items={aspects.map((a) => ({
            label: a.label,
            checked: a.value === cropAspect,
            onSelect: () => fitAspect(a.value),
          }))}
        />
        {simple ? null : (
          <>
            {num(
              "W",
              crop.w,
              (w) => setCrop({ ...crop, w: Math.min(w, doc.width - crop.x) }),
              1,
              doc.width,
              "px",
            )}
            {num(
              "H",
              crop.h,
              (h) => setCrop({ ...crop, h: Math.min(h, doc.height - crop.y) }),
              1,
              doc.height,
              "px",
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setCrop({ x: 0, y: 0, w: doc.width, h: doc.height })}
            >
              Whole picture
            </Button>
          </>
        )}
        <Button size="sm" variant="ghost" onClick={onCancelCrop}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" icon={CheckIcon} onClick={onApplyCrop}>
          Crop
        </Button>
      </div>
    );
  }
  if (tool === "shape") {
    return (
      <div className="flex min-w-0 flex-1 !shrink items-center gap-2 overflow-x-auto [&>*]:shrink-0">
        {name}
        <Segmented
          size="sm"
          label="Shape"
          value={s.shape}
          options={(Object.keys(SHAPE_NAMES) as (keyof typeof SHAPE_NAMES)[]).map((k) => ({
            value: k,
            label: SHAPE_NAMES[k],
          }))}
          onChange={(shape) => setSettings({ shape })}
        />
        <span className="text-2xs text-faint">Drag to draw · Shift keeps it even</span>
      </div>
    );
  }
  if (isBrushTool(tool) && inPanel) {
    return (
      <div className="flex min-w-0 flex-1 !shrink items-center gap-2 overflow-x-auto [&>*]:shrink-0">
        {name}
        <BrushTip tool={tool} />
      </div>
    );
  }
  if (isBrushTool(tool)) {
    const b = s.brush;
    return (
      <div className="flex min-w-0 flex-1 !shrink items-center gap-2 overflow-x-auto [&>*]:shrink-0">
        {name}
        {tool === "fill" || tool === "gradient" ? null : (
          <>
            <SliderNumber
              label="Size"
              value={b.size}
              onChange={(size) => setBrush({ size })}
              min={1}
              max={1000}
              suffix="px"
              curve
            />
            {simple ? null : (
              <>
                <SliderNumber
                  label="Hard"
                  value={Math.round(b.hardness * 100)}
                  onChange={(v) => setBrush({ hardness: v / 100 })}
                  min={0}
                  max={100}
                  suffix="%"
                />
                <SliderNumber
                  label="Flow"
                  value={Math.round(b.flow * 100)}
                  onChange={(v) => setBrush({ flow: v / 100 })}
                  min={1}
                  max={100}
                  suffix="%"
                />
              </>
            )}
          </>
        )}
        <SliderNumber
          label="Opacity"
          value={Math.round(b.opacity * 100)}
          onChange={(v) => setBrush({ opacity: v / 100 })}
          min={1}
          max={100}
          suffix="%"
        />
        {tool === "fill"
          ? num("Tolerance", s.tolerance, (tolerance) => setSettings({ tolerance }), 0, 255)
          : null}
        {PAINT_TOOLS.includes(tool) && !simple ? (
          <span className="flex items-center gap-1.5 text-xs text-muted">
            <Switch
              label="Pen pressure"
              checked={b.pressure}
              onChange={(pressure) => setBrush({ pressure })}
            />
            Pen pressure
          </span>
        ) : null}
        <BrushTip tool={tool} />
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-1 !shrink items-center gap-2 overflow-x-auto [&>*]:shrink-0">
      {name}
    </div>
  );
}

const isBrushTool = (tool: Tool) =>
  PAINT_TOOLS.includes(tool) || tool === "fill" || tool === "gradient";

function BrushTip({ tool }: { tool: Tool }) {
  const tip =
    tool === "clone"
      ? "Alt-click where to copy from"
      : tool === "gradient"
        ? "Drag from the paint color to the second color"
        : tool === "fill"
          ? "Click to fill"
          : "[ and ] change the size";
  return <span className="text-2xs text-faint">{tip}</span>;
}

/** The paint tools' settings, at the top of the side panel. */
function BrushPanel({
  tool,
  settings: s,
  setSettings,
  setBrush,
}: {
  tool: Tool;
  settings: ToolSettings;
  setSettings: (s: Partial<ToolSettings>) => void;
  setBrush: (b: Partial<ToolSettings["brush"]>) => void;
}) {
  if (!isBrushTool(tool)) return null;
  const b = s.brush;
  const stroke = PAINT_TOOLS.includes(tool);
  const pct = (label: string, v: number, set: (v: number) => void, min: number) => (
    <>
      <PropLabel>{label}</PropLabel>
      <SliderField
        label={label}
        value={Math.round(v * 100)}
        min={min}
        max={100}
        suffix="%"
        onCommit={(n) => set(n / 100)}
      />
    </>
  );
  return (
    <InspectorSection title={toolInfo(tool).name}>
      <PropGrid>
        {stroke ? (
          <>
            <PropLabel>Size</PropLabel>
            <SliderField
              label="Size"
              value={b.size}
              min={1}
              max={1000}
              suffix="px"
              curve
              onCommit={(size) => setBrush({ size })}
            />
            {pct("Hardness", b.hardness, (hardness) => setBrush({ hardness }), 0)}
            {pct("Flow", b.flow, (flow) => setBrush({ flow }), 1)}
          </>
        ) : null}
        {pct("Opacity", b.opacity, (opacity) => setBrush({ opacity }), 1)}
        {tool === "fill" ? (
          <>
            <PropLabel>Tolerance</PropLabel>
            <SliderField
              label="Tolerance"
              value={s.tolerance}
              min={0}
              max={255}
              onCommit={(tolerance) => setSettings({ tolerance })}
            />
          </>
        ) : null}
        {stroke ? (
          <>
            <PropLabel>Pen pressure</PropLabel>
            <Switch
              label="Pen pressure"
              checked={b.pressure}
              onChange={(pressure) => setBrush({ pressure })}
            />
          </>
        ) : null}
      </PropGrid>
    </InspectorSection>
  );
}
