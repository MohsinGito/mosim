/**
 * World content in Phaser: `actor(id, x, y)` builds `.mosim/content/actors/<id>.actor.json` as a
 * real Phaser object (an Image or Text for a one-part actor, else a Container), and
 * `scene.load(id)` builds a scene file (camera, layers, actor tree) into a Phaser scene. Nodes are
 * positioned by `transform` (pos, rot in degrees, scale). Placed actors take values from their actor file with
 * overrides (doc 25 C2, `core/actorOverrides.ts`). Content edits update built objects in place; a rebuild
 * goes into the same root object, so references the game holds stay valid (doc 25 Part E).
 */
import type Phaser from "phaser";
import type { ActorLookup, Merged } from "../core/actorOverrides";
import { innerNode, mergeInstance, overrideList } from "../core/actorOverrides";
import { actorFile, fileOf } from "../core/content";
import { didYouMean } from "../core/ids";
import type { Json, JsonObject } from "../core/json";
import { num, obj, pair, scale2, str } from "../core/json";
import { bindNode, resolveBinding, resolveVisible, uiScale } from "../core/layout";
import { getPointer } from "../core/patch";
import type { ContentStore } from "../core/store";
import type { Assets } from "./assets";
import { color } from "./assets";
import type { Visual, VisualCtx } from "./visuals";
import { createVisual, textStyle } from "./visuals";

export const LAYER_DEPTH = 1000;
const MAX_DEPTH = 16;

/**
 * How a content change reached the running game (doc 25 Part E): `now` set values on the live
 * objects, `rebuild` rebuilt nodes into their same root objects, `restart` restarted the scene.
 */
export type ApplyLevel = "now" | "rebuild" | "restart" | "reload";

const RANK: Record<ApplyLevel, number> = { now: 0, rebuild: 1, restart: 2, reload: 3 };

/** The strongest of two levels. */
export function strongest(a: ApplyLevel, b: ApplyLevel): ApplyLevel {
  return RANK[b] > RANK[a] ? b : a;
}

/** What one batch of content changes did to the built nodes. */
export class ApplyLog {
  level: ApplyLevel = "now";
  count = 0;

  note(level: ApplyLevel): void {
    this.count++;
    this.level = strongest(this.level, level);
  }
}

export interface WorldCtx {
  scene: Phaser.Scene;
  runtime: ContentStore;
  assets: Assets;
  /** Collects what reconciling did, for the `applied` report. */
  log?: ApplyLog;
}

/** Where a built node came from, for the editor's hierarchy and patches. */
export interface NodeOrigin {
  file: string;
  pointer: string;
}

/**
 * What `actor()` returns: the actor's root as a real Phaser object. A one-part actor (an image or
 * text with no children) is that Image or Text; anything else is a Container.
 */
export type ActorObject =
  | Phaser.GameObjects.Container
  | Phaser.GameObjects.Image
  | Phaser.GameObjects.Text;

type Holder = Phaser.GameObjects.Container;

/** Data on a built object that survives a rebuild into it. */
const KEEP = new Set(["mosim:actor", "mosim:at", "mosim:rootPos", "mosim:look", "mosim:chain"]);

function propsFor(decl: Json | undefined, given: JsonObject, outer: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const [k, d] of Object.entries(obj(decl) ?? {})) {
    const def = obj(d)?.default;
    if (def !== undefined) out[k] = def;
  }
  for (const [k, v] of Object.entries(given)) out[k] = resolveBinding(v, {}, outer) ?? v;
  return out;
}

/** A node with the look values that read its actor's props filled in (`"flipX": "@flip"`). */
const bound = (node: JsonObject, props: JsonObject): JsonObject => bindNode(node, {}, props);

function actorJson(ctx: WorldCtx, ref: string): JsonObject | undefined {
  const content = ctx.runtime.content;
  return ref.startsWith("kit/") ? content.components[ref.slice(4)] : content.actors[ref];
}

function lookupOf(ctx: WorldCtx): ActorLookup {
  return (ref) => obj(actorJson(ctx, ref)?.root);
}

/**
 * Places an object by a node's transform. An `actor()` root keeps where the game put it
 * (`mosim:at`): its root `pos` is an offset, and a change to it moves the object by the difference,
 * so the game's own moves survive.
 */
function applyTransform(go: ActorObject, node: JsonObject): void {
  const t = obj(node.transform);
  const pos = pair(t?.pos) ?? [0, 0];
  const at = go.getData("mosim:at") as [number, number] | undefined;
  if (at) {
    const last = go.getData("mosim:rootPos") as [number, number] | undefined;
    if (last) go.setPosition(go.x + pos[0] - last[0], go.y + pos[1] - last[1]);
    else go.setPosition(at[0] + pos[0], at[1] + pos[1]);
    go.setData("mosim:rootPos", pos);
  } else go.setPosition(pos[0], pos[1]);
  go.setAngle(num(t?.rot) ?? 0);
  const s = scale2(t?.scale) ?? [1, 1];
  go.setScale(s[0], s[1]);
}

function applyPlacement(go: ActorObject, node: JsonObject, props: JsonObject): void {
  applyTransform(go, node);
  go.setVisible(resolveVisible(node.visible, {}, props));
  go.setAlpha(num(node.alpha) ?? 1);
}

/** An actor instance with `override`: its placement resolved over the actor (doc 25 C2). */
function merged(ctx: WorldCtx, node: JsonObject): Merged | undefined {
  const ref = str(node.actor);
  if (!ref || !overrideList(node)) return undefined;
  const root = obj(actorJson(ctx, ref)?.root);
  return root ? mergeInstance(node, root, lookupOf(ctx)) : undefined;
}

/** The node a built object shows: an instance's actor root gets the instance's look on top. */
function effective(go: Phaser.GameObjects.GameObject, node: JsonObject): JsonObject {
  const look = go.getData("mosim:look") as JsonObject | undefined;
  return look ? innerNode(node, look) : node;
}

/** Builds one node (and its subtree) into a Container. */
export function buildNode(
  ctx: WorldCtx,
  node: JsonObject,
  props: JsonObject,
  origin: NodeOrigin | undefined,
  depth = 0,
  chain: string[] = [],
): Holder {
  const holder = ctx.scene.add.container(0, 0);
  fillNode(ctx, holder, node, props, origin, depth, chain);
  return holder;
}

/** Builds a node into an existing holder (new, or emptied for a rebuild). */
function fillNode(
  ctx: WorldCtx,
  holder: Holder,
  node: JsonObject,
  props: JsonObject,
  origin: NodeOrigin | undefined,
  depth: number,
  chain: string[],
): void {
  const { runtime } = ctx;
  const name = str(node.name) ?? "node";
  holder.setName(name);
  holder.setData("mosim:name", name);
  const bind = str(node.bind);
  if (bind) holder.setData("mosim:bind", bind);
  if (origin) holder.setData("mosim:origin", origin);
  holder.setData("mosim:props", props);
  holder.setData("mosim:depth", depth);
  holder.setData("mosim:chain", chain);
  const m = merged(ctx, node);
  const placed = m?.outer ?? node;
  holder.setData("mosim:sig", signature(placed));
  applyPlacement(holder, placed, props);
  if (depth > MAX_DEPTH) {
    runtime.warn(`nodes nest deeper than ${MAX_DEPTH} levels at "${name}"`);
    return;
  }

  const type = str(node.type) ?? (str(node.actor) ? "actor" : "group");
  const actorRef = str(node.actor);
  if (actorRef) {
    const file = actorJson(ctx, actorRef);
    const root = obj(file?.root);
    if (chain.includes(actorRef)) {
      runtime.warn(`actors nest in a loop: ${[...chain, actorRef].join(" → ")}`, {
        code: "actor.loop",
      });
    } else if (!file || !root) {
      runtime.warn(`no actor "${actorRef}"`);
    } else {
      const inner = ctx.scene.add.container(0, 0);
      if (m) inner.setData("mosim:look", m.look);
      fillNode(
        ctx,
        inner,
        m?.inner ?? root,
        propsFor(file.props, obj(node.props) ?? {}, props),
        { file: actorFile(runtime.content, actorRef), pointer: "/root" },
        depth + 1,
        [...chain, actorRef],
      );
      holder.add(inner);
    }
  } else {
    const image = resolveBinding(node.image, {}, props);
    const vctx: VisualCtx = {
      scene: ctx.scene,
      content: runtime.content,
      assets: ctx.assets,
      resolution: globalThis.devicePixelRatio || 1,
      retry: () => {
        if (!holder.active) return;
        const v = createVisual(vctx, spec);
        if (v) holder.addAt(v, 0);
      },
    };
    const text = resolveBinding(node.text, {}, props);
    const size = pair(node.size);
    const spec = {
      type,
      node: bound(node, props),
      ...(size ? { size } : {}),
      ...(typeof image === "string" ? { image } : {}),
      ...(text !== undefined && text !== null ? { text: String(text) } : {}),
    };
    const visual: Visual | undefined = createVisual(vctx, spec);
    if (visual) holder.add(visual);
    // Graphics and emitters have no bounds of their own; the editor picks by this box.
    if (size) holder.setData("mosim:box", size);
  }

  const children = Array.isArray(node.children) ? node.children : [];
  children.forEach((c, i) => {
    const child = obj(c);
    if (!child) return;
    const childOrigin = origin
      ? { file: origin.file, pointer: `${origin.pointer}/children/${i}` }
      : undefined;
    holder.add(buildNode(ctx, child, props, childOrigin, depth + 1, chain));
  });
}

/** Rebuilds a node into the same holder: children and visual are new, the holder stays. */
function refill(ctx: WorldCtx, holder: Holder, node: JsonObject, origin: NodeOrigin): void {
  const props = (holder.getData("mosim:props") as JsonObject | undefined) ?? {};
  const depth = (holder.getData("mosim:depth") as number | undefined) ?? 0;
  const chain = (holder.getData("mosim:chain") as string[] | undefined) ?? [];
  holder.removeAll(true);
  for (const k of Object.keys(holder.data?.getAll() ?? {}))
    if (k.startsWith("mosim:") && !KEEP.has(k)) holder.data.remove(k);
  fillNode(ctx, holder, node, props, origin, depth, chain);
  if (holder.getData("mosim:actor") !== undefined) sizeToContent(holder);
}

/** What a node's look, transform and child list are, to tell which part a file change touched. */
interface Signature {
  transform: string;
  look: string;
  shape: string;
}

function signature(node: JsonObject): Signature {
  const { children, transform, visible, alpha, ...look } = node;
  const kids = Array.isArray(children) ? children : [];
  return {
    transform: JSON.stringify([transform ?? null, visible ?? null, alpha ?? null]),
    look: JSON.stringify(look),
    shape: JSON.stringify(
      kids.map((c) => {
        const o = obj(c);
        return [
          o?.name ?? null,
          o?.type ?? null,
          o?.actor ?? null,
          JSON.stringify(o?.props ?? null),
        ];
      }),
    ),
  };
}

function isHolder(go: Phaser.GameObjects.GameObject): go is Holder {
  return Array.isArray((go as Holder).list) && go.getData?.("mosim:name") !== undefined;
}

/** Whether a node changed: its own file, or (for an instance with overrides) its actor's. */
function touched(go: Phaser.GameObjects.GameObject, changed: ReadonlySet<string>): boolean {
  const origin = go.getData("mosim:origin") as NodeOrigin | undefined;
  if (!origin) return false;
  if (changed.has(origin.file)) return true;
  const inner = isHolder(go)
    ? go.list.find((c) => c.getData?.("mosim:look") !== undefined)
    : undefined;
  const o = inner?.getData("mosim:origin") as NodeOrigin | undefined;
  return o !== undefined && changed.has(o.file);
}

/**
 * Applies changed content files to already-built nodes in place (hot reload, Scene view edits,
 * undo). Only what changed is touched: a moved node keeps its object (and anything the game did
 * to its siblings); a new look rebuilds its visual; a changed child list or actor rebuilds that
 * subtree into the same holder, so references the game holds stay valid.
 */
export function reconcileBuilt(ctx: WorldCtx, root: Holder, changed: ReadonlySet<string>): void {
  const walk = (c: Holder) => {
    for (const child of [...c.list]) {
      if (!isHolder(child)) continue;
      const origin = child.getData("mosim:origin") as NodeOrigin | undefined;
      if (origin && touched(child, changed)) {
        const node = obj(getPointer(ctx.runtime.fileJson(origin.file), origin.pointer));
        if (!node) {
          child.destroy(true);
          ctx.log?.note("rebuild");
          continue;
        }
        if (reconcileNode(ctx, child, node, origin)) continue;
      }
      walk(child);
    }
  };
  walk(root);
}

/**
 * `reconcileBuilt` for a root that is itself a node (an actor from `actor()`). The object stays
 * the same; when it can't (a one-part actor gained parts), the log says `restart`.
 */
export function reconcileTree<T extends ActorObject>(
  ctx: WorldCtx,
  built: T,
  changed: ReadonlySet<string>,
): T {
  if (built.getData("mosim:leaf") === true) {
    reconcileLeaf(ctx, built as Phaser.GameObjects.Image | Phaser.GameObjects.Text, changed);
    return built;
  }
  const holder = built as Holder;
  const origin = holder.getData("mosim:origin") as NodeOrigin | undefined;
  if (origin && touched(holder, changed)) {
    const node = obj(getPointer(ctx.runtime.fileJson(origin.file), origin.pointer));
    if (node && reconcileNode(ctx, holder, node, origin)) return built;
  }
  reconcileBuilt(ctx, holder, changed);
  return built;
}

/** Updates one node in place. Returns true when it was rebuilt (its subtree is new). */
function reconcileNode(
  ctx: WorldCtx,
  holder: Holder,
  raw: JsonObject,
  origin: NodeOrigin,
): boolean {
  const node = effective(holder, raw);
  const prev = holder.getData("mosim:sig") as Signature | undefined;
  const placed = merged(ctx, node)?.outer ?? node;
  const next = signature(placed);
  const props = (holder.getData("mosim:props") as JsonObject | undefined) ?? {};
  const look = !prev || prev.look !== next.look;
  if (!prev || prev.shape !== next.shape || (look && (node.actor !== undefined || node.props))) {
    refill(ctx, holder, node, origin);
    ctx.log?.note("rebuild");
    return true;
  }
  if (prev.transform !== next.transform) {
    applyPlacement(holder, placed, props);
    ctx.log?.note("now");
  }
  if (look) {
    for (const go of [...holder.list]) if (!isHolder(go)) go.destroy();
    const type = str(node.type) ?? "group";
    const image = resolveBinding(node.image, {}, props);
    const text = resolveBinding(node.text, {}, props);
    const size = pair(node.size);
    const visual = createVisual(
      {
        scene: ctx.scene,
        content: ctx.runtime.content,
        assets: ctx.assets,
        resolution: globalThis.devicePixelRatio || 1,
        retry: () => {},
      },
      {
        type,
        node,
        ...(size ? { size } : {}),
        ...(typeof image === "string" ? { image } : {}),
        ...(text !== undefined && text !== null ? { text: String(text) } : {}),
      },
    );
    if (visual) holder.addAt(visual, 0);
    holder.setData("mosim:box", size);
    const bind = str(node.bind);
    holder.setData("mosim:bind", bind);
    holder.setData("mosim:name", str(node.name) ?? "node");
    holder.setName(str(node.name) ?? "node");
    ctx.log?.note("now");
  }
  holder.setData("mosim:sig", next);
  return false;
}

// --- one-part actors ---------------------------------------------------------------------------

/** Whether an actor root is one Phaser object: an image or text with no parts or box. */
export function isLeafNode(node: JsonObject): boolean {
  if (
    node.actor !== undefined ||
    node.repeat !== undefined ||
    node.rect !== undefined ||
    node.size !== undefined
  )
    return false;
  if (Array.isArray(node.children) && node.children.length > 0) return false;
  const type = str(node.type);
  return type === "text" || (type === "sprite" && typeof node.character !== "string");
}

type Leaf = Phaser.GameObjects.Image | Phaser.GameObjects.Text;

/** Sets a one-part actor's look on its object: texture, frame, tint and flip, or text and style. */
function applyLeafLook(
  ctx: WorldCtx,
  go: Leaf,
  node: JsonObject,
  props: JsonObject,
  latest: () => JsonObject,
): void {
  const content = ctx.runtime.content;
  node = bound(node, props);
  if (go.type === "Text") {
    const t = go as Phaser.GameObjects.Text;
    const text = resolveBinding(node.text, {}, props);
    const s = text === undefined || text === null ? "" : String(text);
    if (t.text !== s) t.setText(s);
    t.setStyle(textStyle(content, node, undefined, globalThis.devicePixelRatio || 1));
    return;
  }
  const img = go as Phaser.GameObjects.Image;
  const image = resolveBinding(node.image, {}, props);
  const retry = () => {
    if (img.active) applyLeafLook(ctx, img, latest(), props, latest);
  };
  const tex = typeof image === "string" ? ctx.assets.texture(ctx.scene, image, retry) : undefined;
  if (tex) {
    const frame =
      typeof node.frame === "string" || typeof node.frame === "number" ? node.frame : tex.frame;
    if (img.texture.key !== tex.key || (frame !== undefined && img.frame.name !== String(frame)))
      img.setTexture(tex.key, frame);
  }
  const tint = color(content.tokens, node.tint);
  if (tint) img.setTint(tint.color);
  else img.clearTint();
  img.setFlip(
    node.flipX === true || node.flip === "x" || node.flip === "xy",
    node.flipY === true || node.flip === "y" || node.flip === "xy",
  );
}

function buildLeaf(
  ctx: WorldCtx,
  node: JsonObject,
  props: JsonObject,
  origin: NodeOrigin,
  at: [number, number],
  chain: string[],
): Leaf {
  const { scene } = ctx;
  const go: Leaf =
    str(node.type) === "text"
      ? scene.add.text(0, 0, "", {}).setOrigin(0.5)
      : scene.add.image(0, 0, "__DEFAULT");
  const latest = () => obj(getPointer(ctx.runtime.fileJson(origin.file), origin.pointer)) ?? node;
  const name = str(node.name) ?? "node";
  go.setName(name);
  go.setData("mosim:leaf", true);
  go.setData("mosim:name", name);
  go.setData("mosim:origin", origin);
  go.setData("mosim:props", props);
  go.setData("mosim:depth", 0);
  go.setData("mosim:chain", chain);
  go.setData("mosim:at", at);
  go.setData("mosim:sig", signature(node));
  applyLeafLook(ctx, go, node, props, latest);
  applyPlacement(go, node, props);
  return go;
}

function reconcileLeaf(ctx: WorldCtx, go: Leaf, changed: ReadonlySet<string>): void {
  const origin = go.getData("mosim:origin") as NodeOrigin | undefined;
  if (!origin || !changed.has(origin.file)) return;
  const node = obj(getPointer(ctx.runtime.fileJson(origin.file), origin.pointer));
  if (!node) return;
  if (!isLeafNode(node) || (str(node.type) === "text") !== (go.type === "Text")) {
    // The game holds this object; a different kind of object can only come from a restart.
    ctx.log?.note("restart");
    return;
  }
  const props = (go.getData("mosim:props") as JsonObject | undefined) ?? {};
  const prev = go.getData("mosim:sig") as Signature | undefined;
  const next = signature(node);
  if (prev?.transform !== next.transform) {
    applyPlacement(go, node, props);
    ctx.log?.note("now");
  }
  if (prev?.look !== next.look) {
    const latest = () => obj(getPointer(ctx.runtime.fileJson(origin.file), origin.pointer)) ?? node;
    applyLeafLook(ctx, go, node, props, latest);
    ctx.log?.note("now");
  }
  go.setData("mosim:sig", next);
}

/** Sets a container's input size from its contents, so `setInteractive()` works on it. */
export function sizeToContent(c: Phaser.GameObjects.Container): void {
  const b = c.getBounds();
  c.setSize(
    Math.max(1, b.width / Math.abs(c.scaleX || 1)),
    Math.max(1, b.height / Math.abs(c.scaleY || 1)),
  );
}

/** Finds a descendant by `bind` or name (case-insensitive). */
export function findNode(
  root: Phaser.GameObjects.GameObject,
  name: string,
): Phaser.GameObjects.GameObject | undefined {
  const want = name.toLowerCase();
  const stack: Phaser.GameObjects.GameObject[] = [root];
  let byName: Phaser.GameObjects.GameObject | undefined;
  while (stack.length > 0) {
    const go = stack.shift() as Phaser.GameObjects.GameObject;
    const bind = go.getData?.("mosim:bind") as string | undefined;
    if (bind?.toLowerCase() === want) return go;
    const n = go.getData?.("mosim:name") as string | undefined;
    if (!byName && n?.toLowerCase() === want) byName = go;
    const list = (go as Phaser.GameObjects.Container).list;
    if (Array.isArray(list)) stack.push(...list);
  }
  return byName;
}

/**
 * Builds `.mosim/content/actors/<id>.actor.json` at `at` (doc 25 C2). Returns the root as a real
 * Phaser object: the Image or Text itself for a one-part actor, else a Container. The root's own
 * `pos` is an offset from `at`.
 */
export function buildActor(
  ctx: WorldCtx,
  id: string,
  props: JsonObject = {},
  at: [number, number] = [0, 0],
): ActorObject {
  const file = ctx.runtime.content.actors[id];
  const root = obj(file?.root);
  if (!file || !root) {
    ctx.runtime.warn(
      `no actor "${id}" (${fileOf(ctx.runtime.content, "actor", id)})${didYouMean(id, Object.keys(ctx.runtime.content.actors))}`,
    );
    return ctx.scene.add.container(at[0], at[1]);
  }
  const origin = { file: fileOf(ctx.runtime.content, "actor", id), pointer: "/root" };
  const given = propsFor(file.props, props, {});
  if (isLeafNode(root)) {
    const go = buildLeaf(ctx, root, given, origin, at, [id]);
    go.setData("mosim:actor", id);
    return go;
  }
  const c = ctx.scene.add.container(0, 0);
  c.setData("mosim:actor", id);
  c.setData("mosim:at", at);
  fillNode(ctx, c, root, given, origin, 0, [id]);
  sizeToContent(c);
  return c;
}

export class SceneHandle {
  constructor(
    readonly id: string,
    /** The scene's root container. It stays the same object for the handle's life. */
    readonly root: Phaser.GameObjects.Container,
    private readonly cleanup: () => void,
    /** Builds the scene's nodes into the root (after it was emptied: a node was added or removed). */
    private readonly fill?: (into: Phaser.GameObjects.Container) => void,
  ) {}

  /** Applies changed content files (paths relative to the content folder). */
  reconcile(ctx: WorldCtx, changed: ReadonlySet<string>): void {
    const file = `scenes/${this.id}.scene.json`;
    if (changed.has(file) && this.fill) {
      const json = obj(ctx.runtime.content.scenes[this.id]?.root);
      const kids = Array.isArray(json?.children) ? json.children.length : 0;
      if (kids !== this.root.list.filter((c) => isHolder(c)).length) {
        this.root.removeAll(true);
        this.fill(this.root);
        ctx.log?.note("rebuild");
        return;
      }
      // Layer changes re-sort the top level.
      const rawLayers = ctx.runtime.content.scenes[this.id]?.layers;
      const layers = Array.isArray(rawLayers) ? rawLayers.map(String) : [];
      for (const c of this.root.list) {
        if (!isHolder(c)) continue;
        const o = c.getData("mosim:origin") as NodeOrigin | undefined;
        const n = o ? obj(getPointer(ctx.runtime.content.scenes[this.id], o.pointer)) : undefined;
        const layer = layers.indexOf(str(n?.layer) ?? "");
        c.setDepth(layer >= 0 ? layer * LAYER_DEPTH : 0);
      }
    }
    reconcileBuilt(ctx, this.root, changed);
    this.root.sort("depth");
  }

  /** A node by `bind` or name. */
  get(name: string): Phaser.GameObjects.GameObject | undefined {
    return findNode(this.root, name);
  }

  destroy(): void {
    this.cleanup();
    this.root.destroy(true);
  }
}

/** Builds a scene file into `scene`: camera, background, layers, and the node tree. */
export function loadScene(ctx: WorldCtx, id: string): SceneHandle {
  const { scene, runtime } = ctx;
  const file = runtime.content.scenes[id];
  const root = obj(file?.root);
  if (!file || !root) {
    runtime.warn(
      `no scene "${id}" (.mosim/content/scenes/${id}.scene.json)${didYouMean(id, Object.keys(runtime.content.scenes))}`,
    );
    return new SceneHandle(id, scene.add.container(0, 0), () => {});
  }
  const layers = Array.isArray(file.layers) ? file.layers.map((l) => String(l)) : [];
  const camera = obj(file.camera) ?? {};
  const bg = color(runtime.content.tokens, camera.bg);
  if (bg) scene.cameras.main.setBackgroundColor(bg.css);
  const view = pair(camera.size) ?? [runtime.content.design.width, runtime.content.design.height];

  const fill = (container: Phaser.GameObjects.Container): void => {
    const current = obj(runtime.content.scenes[id]?.root) ?? root;
    const rawLayers = runtime.content.scenes[id]?.layers;
    const layerList = Array.isArray(rawLayers) ? rawLayers.map(String) : layers;
    const children = Array.isArray(current.children) ? current.children : [];
    children.forEach((c, i) => {
      const child = obj(c);
      if (!child) return;
      const built = buildNode(
        ctx,
        child,
        {},
        { file: `scenes/${id}.scene.json`, pointer: `/root/children/${i}` },
      );
      const layer = layerList.indexOf(str(child.layer) ?? "");
      built.setDepth(layer >= 0 ? layer * LAYER_DEPTH : 0);
      container.add(built);
    });
    container.sort("depth");
  };
  const container = scene.add.container(0, 0);
  container.setData("mosim:scene", id);
  fill(container);

  // Fit the scene's camera view into the canvas, like the UI's canvas scaler.
  const fitCamera = () => {
    const cam = scene.cameras.main;
    const z = uiScale(
      { width: view[0], height: view[1], match: runtime.content.design.match },
      scene.scale.width,
      scene.scale.height,
    );
    cam.setZoom(z);
    cam.centerOn(view[0] / 2, view[1] / 2);
  };
  fitCamera();
  // The Scene view's editor owns the camera (it frames the whole scene and keeps the user's view).
  if (runtime.mode.mode === "scene") return new SceneHandle(id, container, () => {}, fill);
  scene.scale.on("resize", fitCamera);
  return new SceneHandle(id, container, () => scene.scale.off("resize", fitCamera), fill);
}
