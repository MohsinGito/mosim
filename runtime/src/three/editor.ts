/**
 * The 3D editor (dev only; lazy-loaded by the live link in `scene` and `actor` modes, so neither
 * it nor Three's controls ship to players). Orbit editor camera, raycast picking, transform gizmo
 * for move (W) / rotate (E) / scale (R), hand (Q) has no gizmo, F frames the selection.
 *
 * Edit loop (doc 04): a drag moves the object at 60 fps, applies the edit to the in-memory content
 * quietly (no rebuild), and streams `patch` ops on `<pointer>/transform/pos|rot|scale` to Mosim
 * at most once per frame, with one `group` per drag. Mosim saves the file.
 */
import type { Object3D } from "three";
import { BoxHelper, GridHelper, MathUtils } from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { fileOf } from "../core/content";
import type { Json, JsonObject } from "../core/json";
import { obj } from "../core/json";
import type { MosimMessage, Space, Tool } from "../core/link";
import type { PatchOp } from "../core/patch";
import type { EditorApi, LinkHost } from "./devlink";
import { frame } from "./stage";
import { data } from "./world";

const ROTATION_SNAP = MathUtils.degToRad(15);

function round(v: number, digits: number): number {
  const k = 10 ** digits;
  return Math.round(v * k) / k || 0;
}

function at(doc: Json | undefined, pointer: string): Json | undefined {
  let v = doc;
  for (const key of pointer.split("/").slice(1)) {
    const k = key.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(v)) v = v[Number(k)];
    else v = obj(v)?.[k];
  }
  return v;
}

/** Transform ops for `o`'s current placement (only the part the tool changes). */
export function transformOps(
  o: Object3D,
  pointer: string,
  node: JsonObject | undefined,
  part: "pos" | "rot" | "scale",
): PatchOp[] {
  const ops: PatchOp[] = [];
  if (!obj(node?.transform)) ops.push({ op: "add", path: `${pointer}/transform`, value: {} });
  let value: Json;
  if (part === "pos") value = o.position.toArray().map((v) => round(v, 3));
  else if (part === "rot")
    value = [o.rotation.x, o.rotation.y, o.rotation.z].map((r) => round(MathUtils.radToDeg(r), 2));
  else {
    const s = o.scale.toArray().map((v) => round(v, 3));
    value = s[0] === s[1] && s[1] === s[2] ? (s[0] ?? 1) : s;
  }
  ops.push({ op: "add", path: `${pointer}/transform/${part}`, value });
  return ops;
}

export function attach(host: LinkHost): EditorApi {
  const { m, link } = host;
  const stage = m.stage;
  const canvas = m.options.renderer?.domElement;
  if (!stage || !canvas) return { select: () => {}, handle: () => {} };
  const { scene, camera } = stage;
  const runtime = m.runtime;

  const orbit = new OrbitControls(camera, canvas);
  orbit.target.copy(stage.target);
  orbit.update();

  const gizmo = new TransformControls(camera, canvas);
  const helper = gizmo.getHelper();
  helper.userData.mosimEditor = true;
  scene.add(helper);

  let grid = new GridHelper(40, 40, 0x555a66, 0x30333c);
  grid.userData.mosimEditor = true;
  scene.add(grid);

  const box = new BoxHelper(scene, 0x8b7cf6);
  box.userData.mosimEditor = true;
  box.visible = false;
  scene.add(box);

  let tool: Tool = "move";
  let space: Space = "world";
  let selectedId: string | null = null;
  let selected: Object3D | undefined;
  let group = "";
  let dragFile: string | undefined;
  const queued = new Map<string, Map<string, PatchOp>>();
  let flushQueued = false;

  // Rect in 3D resizes on the object's plane: scale with the Z handle hidden.
  const gizmoMode = () =>
    tool === "rotate"
      ? "rotate"
      : tool === "scale" || tool === "rect"
        ? "scale"
        : ("translate" as const);
  const part = () =>
    tool === "rotate" ? "rot" : tool === "scale" || tool === "rect" ? "scale" : "pos";

  const refreshGizmo = () => {
    const editable = selected && data(selected).mosimOrigin;
    if (selected && editable && tool !== "hand") {
      gizmo.setMode(gizmoMode());
      // Scale always runs on the object's own axes; move and rotate follow the toggle.
      gizmo.setSpace(gizmoMode() === "scale" ? "local" : space);
      gizmo.showZ = tool !== "rect";
      gizmo.attach(selected);
    } else gizmo.detach();
    box.visible = selected !== undefined;
    if (selected) box.setFromObject(selected);
  };

  const select = (id: string | null) => {
    selectedId = id;
    selected = id ? host.objects.get(id) : undefined;
    refreshGizmo();
  };

  const flush = () => {
    flushQueued = false;
    for (const [file, q] of queued)
      link.send({ type: "patch", file, ops: [...q.values()], ...(group ? { group } : {}) });
    queued.clear();
  };

  /** Applies ops locally now (without a rebuild) and queues them for Mosim. */
  const apply = (file: string, ops: PatchOp[], quiet: boolean) => {
    if (quiet) m.quietly(() => runtime.patch(file, ops, { force: true }));
    else runtime.patch(file, ops, { force: true });
    let q = queued.get(file);
    if (!q) {
      q = new Map();
      queued.set(file, q);
    }
    // Ops set whole values, so only the newest per path matters (the `transform: {}` add first).
    for (const op of ops) {
      q.delete(op.path);
      q.set(op.path, op);
    }
    if (!flushQueued) {
      flushQueued = true;
      requestAnimationFrame(flush);
    }
  };

  gizmo.addEventListener("dragging-changed", (e) => {
    const dragging = (e as unknown as { value: boolean }).value;
    orbit.enabled = !dragging;
    const origin = selected ? data(selected).mosimOrigin : undefined;
    if (dragging) {
      group = `drag-${Date.now().toString(36)}`;
      dragFile = origin?.file;
      if (dragFile) runtime.hold(dragFile, true);
    } else if (dragFile) {
      const file = dragFile;
      dragFile = undefined;
      flush();
      runtime.hold(file, false);
      // Rebuild once so other instances of an edited actor catch up.
      const json = runtime.fileJson(file);
      if (json !== undefined) runtime.reload({ [file]: json }, { force: true });
    }
  });
  gizmo.addEventListener("objectChange", () => {
    if (!selected) return;
    const origin = data(selected).mosimOrigin;
    if (!origin) return;
    const node = obj(at(runtime.fileJson(origin.file), origin.pointer));
    apply(origin.file, transformOps(selected, origin.pointer, node, part()), true);
    box.setFromObject(selected);
  });

  // Click (not drag) to select.
  let down: { x: number; y: number } | undefined;
  canvas.addEventListener("pointerdown", (e) => {
    down = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener("pointerup", (e) => {
    if (!down || gizmo.dragging) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = undefined;
    if (moved > 4 || (gizmo.axis && selected)) return;
    const r = canvas.getBoundingClientRect();
    const hit = host.pickWorld(e.clientX - r.left, e.clientY - r.top);
    const id = hit ? (host.idOf(hit) ?? null) : null;
    select(id);
    link.send({ type: "select", id });
  });

  const setTool = (t: Tool) => {
    tool = t;
    refreshGizmo();
  };

  const focus = (o: Object3D | undefined) => {
    if (!o) return;
    const c = frame(camera, o);
    if (c) {
      orbit.target.copy(c);
      orbit.update();
    }
  };

  window.addEventListener("keydown", (e) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && (key === "z" || key === "y")) {
      e.preventDefault();
      link.send({ type: "command", name: key === "y" || e.shiftKey ? "redo" : "undo" });
      return;
    }
    if (mod) return;
    const tools: Record<string, Tool> = {
      q: "hand",
      w: "move",
      e: "rotate",
      r: "scale",
      t: "rect",
    };
    const t = tools[key];
    if (t) {
      setTool(t);
      link.send({ type: "tool", tool: t, space });
    } else if (key === "x") {
      space = space === "world" ? "local" : "world";
      refreshGizmo();
      link.send({ type: "tool", tool, space });
    } else if (key === "f") focus(selected);
    else if (e.key === "Escape") {
      select(null);
      link.send({ type: "select", id: null });
    }
  });

  m.loop.onTick(() => {
    if (selected && !gizmo.dragging) box.setFromObject(selected);
  });

  // After hot reload the selected object is new: find it again once the tree is rebuilt.
  m.onRebuild(() => {
    gizmo.detach();
    requestAnimationFrame(() => requestAnimationFrame(() => select(selectedId)));
  });

  const stageFile = () =>
    stage.handle?.file ??
    (m.runtime.mode.id ? fileOf(m.runtime.content, "actor", m.runtime.mode.id) : undefined);

  const drop = (actor: string, x: number, y: number) => {
    const file = stageFile();
    const doc = file ? runtime.fileJson(file) : undefined;
    const root = obj(at(doc, "/root"));
    if (!file || !root) return;
    const parent = stage.handle?.root ?? stage.actor?.children[0];
    const p = host.worldAt(x, y);
    parent?.worldToLocal(p);
    const children = Array.isArray(root.children) ? root.children : undefined;
    const ops: PatchOp[] = children ? [] : [{ op: "add", path: "/root/children", value: [] }];
    ops.push({
      op: "add",
      path: "/root/children/-",
      value: {
        name: actor.split("/").pop() ?? actor,
        actor,
        transform: { pos: p.toArray().map((v) => round(v, 3)) },
      },
    });
    group = `drop-${Date.now().toString(36)}`;
    apply(file, ops, false);
    selectedId = `${file}#/root/children/${children?.length ?? 0}`;
    link.send({ type: "select", id: selectedId });
  };

  const handle = (msg: MosimMessage) => {
    switch (msg.type) {
      case "tool": {
        if (msg.space) space = msg.space;
        setTool(msg.tool);
        const snap = msg.snap ?? 0;
        gizmo.setTranslationSnap(snap > 0 ? snap : null);
        gizmo.setRotationSnap(snap > 0 ? ROTATION_SNAP : null);
        gizmo.setScaleSnap(snap > 0 ? 0.1 : null);
        break;
      }
      case "grid": {
        const step = msg.size && msg.size > 0 ? msg.size : 1;
        scene.remove(grid);
        grid.dispose();
        grid = new GridHelper(step * 40, 40, 0x555a66, 0x30333c);
        grid.userData.mosimEditor = true;
        grid.visible = msg.show;
        scene.add(grid);
        break;
      }
      case "focus":
        focus(host.objects.get(msg.id));
        break;
      case "drop":
        drop(msg.actor, msg.x, msg.y);
        break;
      default:
        break;
    }
  };

  return { select, handle };
}
