/**
 * The live link for Three games (dev only; loaded with `import()` so production builds never
 * contain it). Reports the hierarchy, node rects, lint, perf and console to Mosim, and obeys its
 * play/pause/step/timescale, state swaps, live patches, reloads, moment previews and picks.
 * In `scene` and `actor` modes it also loads the editor chunk (camera, gizmos, picking).
 */
import type { Object3D } from "three";
import { Box3, Plane, Raycaster, REVISION, Vector2, Vector3 } from "three";
import { forwardCapture } from "../core/capture";
import { fileOf } from "../core/content";
import type { JsonObject } from "../core/json";
import type { Rect } from "../core/layout";
import type { LintIssue, MomentAt, TreeNode } from "../core/link";
import { captureConsole, forwardIssues, forwardProbes, forwardRetention, Link } from "../core/link";
import { lintLayout } from "../core/lint";
import { retentionMoments } from "../core/recorder";
import { shrinkShot } from "../core/shot";
import type { DomLayout } from "../dom/ui";
import type { At } from "./feel";
import type { MosimThree } from "./game";
import { data } from "./world";

const PERF_MS = 1000;

/** What the editor chunk gets from the link. */
export interface LinkHost {
  m: MosimThree;
  link: Link;
  /** World objects by tree id (rebuilt with every tree). */
  objects: Map<string, Object3D>;
  idOf(o: Object3D): string | undefined;
  /** The tree node for an id (source file and pointer). */
  node(id: string): TreeNode | undefined;
  /** The nearest selectable node for a raycast hit. */
  selectable(o: Object3D): Object3D | undefined;
  /** Canvas CSS px → world: the first hit, else the ground plane (y = 0). */
  worldAt(x: number, y: number): Vector3;
  pickWorld(x: number, y: number): Object3D | undefined;
  sendTree(): void;
}

export interface EditorApi {
  select(id: string | null): void;
  handle(msg: import("../core/link").MosimMessage): void;
}

export function connect(m: MosimThree): Link | undefined {
  const url = m.runtime.mode.link;
  if (!url) return undefined;
  const link = new Link(url);
  link.send({ type: "hello", engine: "three", version: REVISION, mode: m.runtime.mode.mode });
  captureConsole(link);
  forwardIssues(link, m.runtime);
  forwardProbes(
    link,
    m.runtime.probes,
    undefined,
    // The Scenario's picture comes from this same game once it has had a moment to show it.
    (id) => void new Promise((r) => setTimeout(r, SETTLE_MS)).then(() => sendShot(m, link, id)),
  );
  if (m.runtime.retention.recording) forwardRetention(link, m.runtime.retention);
  forwardCapture(link, {
    onMoment: retentionMoments(m.runtime.retention),
    canvas: () => {
      const c = m.options.renderer?.domElement;
      return c instanceof HTMLCanvasElement ? c : undefined;
    },
    // Drawn now and read in the same task, before WebGL clears it.
    snapshot: async () => {
      const r = m.options.renderer;
      const c = r?.domElement;
      if (!r || !(c instanceof HTMLCanvasElement)) return undefined;
      r.render(m.options.scene, m.options.camera);
      try {
        return c.toDataURL("image/png");
      } catch {
        return undefined;
      }
    },
  });

  const objects = new Map<string, Object3D>();
  const ids = new WeakMap<Object3D, string>();
  let nodes: TreeNode[] = [];
  let lastRects = new Map<string, string>();
  let treeQueued = false;
  let editor: EditorApi | undefined;

  const canvasBox = () => m.options.renderer?.domElement.getBoundingClientRect();

  const buildTree = (): TreeNode[] => {
    objects.clear();
    const out: TreeNode[] = [];
    for (const h of m.shownUi.openLayouts()) {
      for (const n of h.laidOut()) {
        const file = n.component
          ? fileOf(m.runtime.content, "component", n.component)
          : fileOf(m.runtime.content, "layout", h.id);
        out.push({
          id: `ui:${h.id}/${n.trail}`,
          name: n.name,
          type: n.type,
          ...(n.parent !== undefined ? { parent: `ui:${h.id}/${n.parent}` } : {}),
          source:
            n.pointer !== undefined ? { file, pointer: n.pointer } : { code: `repeat in ${file}` },
          visible: n.visible,
        });
      }
    }
    const add = (
      o: Object3D,
      base: string,
      parent: string | undefined,
      source: TreeNode["source"],
      type: string,
    ) => {
      let id = base;
      for (let i = 2; objects.has(id); i++) id = `${base}~${i}`;
      objects.set(id, o);
      ids.set(o, id);
      out.push({
        id,
        name: data(o).mosimName ?? (o.name || o.type),
        type,
        ...(parent ? { parent } : {}),
        source,
        visible: o.visible,
      });
      return id;
    };
    const walk = (o: Object3D, parent: string | undefined) => {
      const d = data(o);
      const origin = d.mosimOrigin;
      const id = add(
        o,
        origin ? `${origin.file}#${origin.pointer}` : `code:${o.uuid}`,
        parent,
        origin ? { file: origin.file, pointer: origin.pointer } : { code: "scene" },
        d.mosimType ?? o.type,
      );
      for (const c of o.children) if (data(c).mosimName) walk(c, id);
    };
    for (const o of m.view.scene.children) {
      const d = data(o);
      if (o.userData.mosimHelper || o.userData.mosimEditor) continue;
      if (d.mosimScene || d.mosimActor) {
        for (const c of o.children) if (data(c).mosimName) walk(c, undefined);
      } else {
        const id = add(
          o,
          `code:${o.uuid}`,
          undefined,
          { code: o.name ? `scene: ${o.name}` : "scene" },
          o.type,
        );
        // Actors the game's code put inside its own groups are still content, under them.
        const inside = (p: Object3D) => {
          for (const c of p.children) {
            if (data(c).mosimActor) for (const n of c.children) walk(n, id);
            else if (!data(c).mosimName) inside(c);
          }
        };
        inside(o);
      }
    }
    return out;
  };

  const box = new Box3();
  const corner = new Vector3();
  const worldRect = (o: Object3D): Rect | undefined => {
    const c = canvasBox();
    if (!c) return undefined;
    box.setFromObject(o);
    if (box.isEmpty()) return undefined;
    const cam = m.view.camera;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      corner.set(
        i & 1 ? box.max.x : box.min.x,
        i & 2 ? box.max.y : box.min.y,
        i & 4 ? box.max.z : box.min.z,
      );
      corner.project(cam);
      if (corner.z > 1) return undefined; // behind the camera
      x0 = Math.min(x0, corner.x);
      x1 = Math.max(x1, corner.x);
      y0 = Math.min(y0, corner.y);
      y1 = Math.max(y1, corner.y);
    }
    return {
      x: ((x0 + 1) / 2) * c.width,
      y: ((1 - y1) / 2) * c.height,
      w: ((x1 - x0) / 2) * c.width,
      h: ((y1 - y0) / 2) * c.height,
    };
  };

  const sendRects = () => {
    const changed: Record<string, Rect> = {};
    const next = new Map<string, string>();
    const put = (id: string, r: Rect | undefined) => {
      if (!r) return;
      const key = `${r.x.toFixed(1)},${r.y.toFixed(1)},${r.w.toFixed(1)},${r.h.toFixed(1)}`;
      next.set(id, key);
      if (lastRects.get(id) !== key) changed[id] = r;
    };
    for (const h of m.shownUi.openLayouts()) {
      const s = h.scale;
      for (const n of h.laidOut())
        put(`ui:${h.id}/${n.trail}`, {
          x: n.rect.x * s,
          y: n.rect.y * s,
          w: n.rect.w * s,
          h: n.rect.h * s,
        });
    }
    for (const [id, o] of objects) put(id, worldRect(o));
    lastRects = next;
    if (Object.keys(changed).length > 0) link.sendRects(changed);
  };

  const sendLint = () => {
    const issues: LintIssue[] = [];
    const root = m.uiRoot?.getBoundingClientRect();
    for (const h of m.shownUi.openLayouts()) {
      const screen = { w: (root?.width ?? 0) / h.scale, h: (root?.height ?? 0) / h.scale };
      for (const i of lintLayout(h.laidOut(), screen))
        issues.push({ ...i, node: `ui:${h.id}/${i.node}` });
    }
    link.send({ type: "lint", issues });
  };

  // The Scenario the Scene view's game has settled and paused on.
  let shown: string | undefined;
  const sendStatus = () => {
    const scene = m.scene.loaded()[0]?.id;
    link.send({
      type: "status",
      ...(scene ? { scene } : {}),
      layouts: m.shownUi.openLayouts().map((h) => h.id),
      paused: m.loop.paused,
      ...(shown ? { scenario: shown } : {}),
    });
  };

  const sendTree = () => {
    if (treeQueued) return;
    treeQueued = true;
    m.loop.raf(() => {
      treeQueued = false;
      nodes = buildTree();
      link.send({ type: "tree", nodes });
      sendLint();
      sendRects();
      sendStatus();
    });
  };

  // The tree changes when layouts open/close/relayout, scenes load, or objects are added.
  let lastShape = "";
  const shape = () => {
    let n = 0;
    m.view.scene.traverse(() => {
      n++;
    });
    return `${n}|${m.shownUi
      .openLayouts()
      .map((h) => `${h.id}:${h.laidOut().length}`)
      .join(",")}`;
  };
  let frames = 0;
  let ms = 0;
  m.loop.onTick((_dt, raw) => {
    frames++;
    ms += raw * 1000;
    const s = shape();
    if (s !== lastShape) {
      lastShape = s;
      sendTree();
    } else sendRects();
  });
  setInterval(() => {
    // Nothing changes while the game is paused (its frames stop with it).
    if (m.loop.paused) {
      frames = 0;
      ms = 0;
      return;
    }
    const info = (m.options.renderer as { info?: { render?: { calls?: number } } } | undefined)
      ?.info;
    link.send({
      type: "perf",
      fps: Math.round((frames * 1000) / PERF_MS),
      ms: frames ? Math.round((ms / frames) * 10) / 10 : 0,
      ...(info?.render?.calls !== undefined ? { draws: info.render.calls } : {}),
    });
    frames = 0;
    ms = 0;
  }, PERF_MS);

  const layoutOf = (id: string): DomLayout | undefined => {
    const h = m.shownUi.get(id);
    return h && !h.isClosed ? h : undefined;
  };

  const raycaster = new Raycaster();
  const ndc = (x: number, y: number) => {
    const c = canvasBox();
    return new Vector2((x / (c?.width || 1)) * 2 - 1, -(y / (c?.height || 1)) * 2 + 1);
  };
  const selectable = (o: Object3D): Object3D | undefined => {
    const file =
      m.stage?.handle?.file ??
      (m.stage?.actor ? fileOf(m.runtime.content, "actor", m.runtime.mode.id ?? "") : undefined);
    let nearest: Object3D | undefined;
    let top: Object3D | undefined;
    for (let p: Object3D | null = o; p; p = p.parent) {
      if (p.userData.mosimEditor) return undefined;
      const d = data(p);
      if (!d.mosimName) {
        if (p.parent === m.view.scene && !d.mosimScene && !d.mosimActor && !nearest) top = p; // code-made
        continue;
      }
      nearest ??= p;
      if (file && d.mosimOrigin?.file === file) return p;
    }
    return nearest ?? top;
  };
  const pickWorld = (x: number, y: number): Object3D | undefined => {
    raycaster.setFromCamera(ndc(x, y), m.view.camera);
    for (const hit of raycaster.intersectObjects(m.view.scene.children, true)) {
      if (!hit.object.visible || hit.object.userData.mosimHelper) continue;
      const s = selectable(hit.object);
      if (s) return s;
    }
    return undefined;
  };
  const worldAt = (x: number, y: number): Vector3 => {
    raycaster.setFromCamera(ndc(x, y), m.view.camera);
    const hit = raycaster
      .intersectObjects(m.view.scene.children, true)
      .find((h) => !h.object.userData.mosimEditor && !h.object.userData.mosimHelper);
    if (hit) return hit.point;
    const out = new Vector3();
    return (
      raycaster.ray.intersectPlane(new Plane(new Vector3(0, 1, 0), 0), out) ?? out.set(0, 0, 0)
    );
  };
  const pickUi = (x: number, y: number): string | undefined => {
    const layouts = m.shownUi.openLayouts();
    for (let li = layouts.length - 1; li >= 0; li--) {
      const h = layouts[li] as DomLayout;
      const laid = h.laidOut();
      for (let i = laid.length - 1; i >= 0; i--) {
        const n = laid[i];
        if (!n?.visible || n.type === "group" || n.type === "stack") continue;
        const r = n.rect;
        const s = h.scale;
        if (x >= r.x * s && y >= r.y * s && x <= (r.x + r.w) * s && y <= (r.y + r.h) * s)
          return `ui:${h.id}/${n.trail}`;
      }
    }
    return undefined;
  };

  const host: LinkHost = {
    m,
    link,
    objects,
    idOf: (o) => ids.get(o),
    node: (id) => nodes.find((n) => n.id === id),
    selectable,
    worldAt,
    pickWorld,
    sendTree,
  };

  const resolveAt = (at: MomentAt | undefined): At | undefined => {
    if (!at) return undefined;
    if ("node" in at) {
      if (at.node.startsWith("ui:")) {
        const [layout, ...trail] = at.node.slice(3).split("/");
        return (
          layoutOf(layout ?? "")?.el.querySelector<HTMLElement>(
            `[data-mosim-node="${CSS.escape(trail.join("/"))}"]`,
          ) ?? undefined
        );
      }
      return objects.get(at.node);
    }
    return worldAt(at.x, at.y);
  };

  link.on("reload", (msg) => {
    m.runtime.resetIssues();
    m.runtime.reload(msg.files);
  });
  link.on("patch", (msg) => m.runtime.patch(msg.file, msg.ops));
  link.on("state", (msg) => {
    const states = m.runtime.states(msg.layout);
    layoutOf(msg.layout)?.replace((states[msg.state] ?? {}) as JsonObject);
    sendTree();
  });
  link.on("pause", () => {
    m.loop.pause();
    sendStatus();
  });
  link.on("play", () => {
    m.loop.resume();
    sendStatus();
  });
  link.on("step", () => m.loop.step());
  link.on("timescale", (msg) => m.loop.timescale(msg.scale));
  link.on("moment", (msg) => {
    const at = resolveAt(msg.at);
    m.moment(msg.id, at ? { at } : {});
  });
  link.on("restart-scene", () => {
    // Three has no scene manager: the game's own restart (`game.onSceneRestart`), else a reload.
    if (!m.runtime.probes.restartScene()) location.reload();
  });
  // The Scene view of a Scenario never plays the game's sound (only Play does).
  if (m.runtime.mode.edit) m.sounds.mute(true);
  link.on("safe", (msg) => m.ui.setSafeArea(msg.insets));
  link.on("pick", (msg) => {
    const ui = pickUi(msg.x, msg.y);
    const o = ui ? undefined : pickWorld(msg.x, msg.y);
    const id = ui ?? (o ? (ids.get(o) ?? null) : null);
    if (editor) editor.select(id);
    link.send({ type: "select", id });
  });
  let selected: string | null = null;
  link.on("select", (msg) => {
    selected = msg.id;
    editor?.select(msg.id);
  });
  for (const type of ["tool", "grid", "focus", "drop"] as const) {
    link.on(type, (msg) => editor?.handle(msg));
  }

  m.runtime.onChange(() => sendTree());
  m.onRebuild(() => sendTree());
  if (m.stage && (m.runtime.mode.mode === "scene" || m.runtime.mode.mode === "actor")) {
    void import("./editor").then((e) => {
      editor = e.attach(host);
      editor.select(selected);
    });
  }
  // The Scene view of a Scenario (`edit=1`): the game runs the Scenario, is given a moment to
  // finish what it shows, then holds still so its objects can be selected and edited. Picking
  // another Scenario runs it here, in place.
  if (m.runtime.mode.edit) {
    const hold = (id: string) =>
      new Promise<void>((r) => setTimeout(r, SETTLE_MS)).then(() => {
        sendShot(m, link, id);
        shown = id;
        m.loop.pause();
        sendStatus();
        sendTree();
      });
    const first = m.runtime.mode.scenario;
    const booted = first ? m.runtime.ready.then(() => hold(first)) : Promise.resolve();
    let picks = 0;
    link.on("open-scenario", async ({ id }) => {
      const pick = ++picks;
      shown = undefined;
      await booted;
      if (pick !== picks) return;
      m.loop.resume();
      await Promise.race([
        m.runtime.probes.run(id),
        new Promise<void>((r) => setTimeout(r, SWITCH_MS)),
      ]);
      if (pick === picks) await hold(id);
    });
  }
  sendTree();
  return link;
}

/** How long a Scenario's game runs on before Scene view holds it still. */
const SETTLE_MS = 600;
/** Longest a Scenario may take to run before Scene view holds the game anyway. */
const SWITCH_MS = 8000;

/** A Scenario's picture from this open game (doc 29): drawn now, read in the same task. */
function sendShot(m: MosimThree, link: Link, id: string): void {
  const renderer = m.options.renderer;
  const canvas = renderer?.domElement;
  if (renderer && canvas instanceof HTMLCanvasElement) {
    renderer.render(m.options.scene, m.options.camera);
    const png = shrinkShot(canvas, canvas.width, canvas.height);
    if (png) link.send({ type: "scenario-shot", id, png });
  }
}
