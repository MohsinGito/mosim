/**
 * World content in Three: `actor(id, props)` builds `.mosim/content/actors/<id>.actor.json` into an
 * Object3D tree, and `scene.load(id)` builds a scene file (background, fog, camera, node tree)
 * into a `THREE.Scene`. Nodes are placed by `transform` (pos, rot in degrees, scale; 2 or 3
 * components). Every built node is a `Group` holder carrying its name, bind and origin in
 * `userData`; its visual (sprite, mesh, light…) is a child marked `mosimVisual`.
 */
import type { Camera, Material, Object3D, Scene } from "three";
import {
  AmbientLight,
  BoxGeometry,
  BufferGeometry,
  CapsuleGeometry,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  Fog,
  Group,
  LineBasicMaterial,
  LineLoop,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OrthographicCamera,
  PerspectiveCamera,
  PlaneGeometry,
  PointLight,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  Color as ThreeColor,
} from "three";
import { actorFile, fileOf } from "../core/content";
import type { Json, JsonObject } from "../core/json";
import { num, obj, pair, str } from "../core/json";
import { resolveBinding, resolveVisible } from "../core/layout";
import type { ContentStore } from "../core/store";
import type { Assets } from "./assets";
import { modelHolder, textTexture } from "./assets";
import type { Loop } from "./loop";
import { Emitter } from "./particles";
import { color, dispose, materials } from "./util";

const MAX_DEPTH = 16;

export interface WorldCtx {
  runtime: ContentStore;
  assets: Assets;
  loop: Loop;
  /** Pixels per world unit, for px-sized things (image sizes, feel offsets). Default 100. */
  unit: number;
  /** Plays a moment at an object (character clip events). */
  moment?: (id: string, at: Object3D) => void;
}

/** Where a built node came from, for the editor's hierarchy and patches. */
export interface NodeOrigin {
  file: string;
  pointer: string;
}

/** `userData` keys the adapter sets on holders. */
export interface MosimUserData {
  mosimName?: string;
  mosimBind?: string;
  mosimOrigin?: NodeOrigin;
  mosimType?: string;
  /** On the visual child of a holder (not a node of its own). */
  mosimVisual?: boolean;
  /** On an actor instance from `actor()`. */
  mosimActor?: string;
  mosimProps?: JsonObject;
  /** On a scene root. */
  mosimScene?: string;
}

export function data(o: Object3D): MosimUserData {
  return o.userData as MosimUserData;
}

function propsFor(decl: Json | undefined, given: JsonObject, outer: JsonObject): JsonObject {
  const out: JsonObject = {};
  for (const [k, d] of Object.entries(obj(decl) ?? {})) {
    const def = obj(d)?.default;
    if (def !== undefined) out[k] = def;
  }
  for (const [k, v] of Object.entries(given)) out[k] = resolveBinding(v, {}, outer) ?? v;
  return out;
}

function vec(v: Json | undefined, fill: number): [number, number, number] | undefined {
  const n = num(v);
  if (n !== undefined) return [n, n, n];
  if (!Array.isArray(v) || v.length < 2 || !v.every((x) => typeof x === "number")) return undefined;
  const a = v as number[];
  return [a[0] ?? fill, a[1] ?? fill, a[2] ?? fill];
}

/** Applies a node's `transform` (2D or 3D; rotation in degrees) to `o`. */
export function applyTransform(o: Object3D, transform: Json | undefined): void {
  const t = obj(transform);
  const pos = vec(t?.pos, 0) ?? [0, 0, 0];
  o.position.set(pos[0], pos[1], pos[2]);
  const r = t?.rot;
  const rot = typeof r === "number" ? [0, 0, r] : (vec(r, 0) ?? [0, 0, 0]);
  o.rotation.set(
    MathUtils.degToRad(rot[0] ?? 0),
    MathUtils.degToRad(rot[1] ?? 0),
    MathUtils.degToRad(rot[2] ?? 0),
  );
  const s = vec(t?.scale, 1) ?? [1, 1, 1];
  o.scale.set(s[0], s[1], s[2]);
}

function setOpacity(root: Object3D, alpha: number): void {
  for (const m of materials(root)) {
    m.transparent = true;
    m.opacity = alpha;
  }
}

/** Builds one node (and its subtree) into a `Group` holder. */
export function buildNode(
  ctx: WorldCtx,
  node: JsonObject,
  props: JsonObject,
  origin: NodeOrigin | undefined,
  depth = 0,
): Group {
  const { runtime } = ctx;
  const holder = new Group();
  const name = str(node.name) ?? "node";
  holder.name = name;
  const ud = data(holder);
  ud.mosimName = name;
  const bind = str(node.bind);
  if (bind) ud.mosimBind = bind;
  if (origin) ud.mosimOrigin = origin;
  applyTransform(holder, node.transform);
  holder.visible = resolveVisible(node.visible, {}, props);
  const actorRef = str(node.actor);
  const type = str(node.type) ?? (actorRef ? "actor" : "group");
  ud.mosimType = type;
  if (depth > MAX_DEPTH) return holder;

  if (actorRef) {
    const isKit = actorRef.startsWith("kit/");
    const id = isKit ? actorRef.slice(4) : actorRef;
    const file = isKit ? runtime.content.components[id] : runtime.content.actors[id];
    const root = obj(file?.root);
    if (!file || !root) {
      runtime.warn(`no actor "${actorRef}"`);
    } else {
      holder.add(
        buildNode(
          ctx,
          root,
          propsFor(file.props, obj(node.props) ?? {}, props),
          {
            file: actorFile(runtime.content, actorRef),
            pointer: "/root",
          },
          depth + 1,
        ),
      );
    }
  } else {
    const visual = createVisual(ctx, type, node, props);
    if (visual) {
      data(visual).mosimVisual = true;
      holder.add(visual);
    }
  }

  const children = Array.isArray(node.children) ? node.children : [];
  children.forEach((c, i) => {
    const child = obj(c);
    if (!child) return;
    const childOrigin = origin
      ? { file: origin.file, pointer: `${origin.pointer}/children/${i}` }
      : undefined;
    holder.add(buildNode(ctx, child, props, childOrigin, depth + 1));
  });
  const alpha = num(node.alpha);
  if (alpha !== undefined && alpha < 1) setOpacity(holder, alpha);
  return holder;
}

/** Builds a `mesh` node that names a `character`; set by `useCharacters()`. */
let characterHolder: ((ctx: WorldCtx, node: JsonObject) => Group) | undefined;

/** Turns registered characters (glTF models and rigs) on for content built in this page. */
export function setCharacterHolder(fn: (ctx: WorldCtx, node: JsonObject) => Group): void {
  characterHolder = fn;
}

/** The engine object for a leaf node, or undefined for `group`, `stack`, `slot`. */
function createVisual(
  ctx: WorldCtx,
  type: string,
  node: JsonObject,
  props: JsonObject,
): Object3D | undefined {
  const tokens = ctx.runtime.content.tokens;
  const size = pair(node.size);
  const tint = color(tokens, resolveBinding(node.tint ?? node.color, {}, props) ?? undefined);
  switch (type) {
    case "sprite": {
      const image = resolveBinding(node.image, {}, props);
      const mat = new SpriteMaterial({ color: tint?.hex ?? 0xffffff, transparent: true });
      const sprite = new Sprite(mat);
      const flip = Array.isArray(node.flip) ? node.flip : [];
      const fx = flip[0] === true ? -1 : 1;
      const fy = flip[1] === true ? -1 : 1;
      const resize = (w: number, h: number) => sprite.scale.set(w * fx, h * fy, 1);
      if (size) resize(size[0], size[1]);
      if (typeof image === "string") {
        mat.map = ctx.assets.texture(image, (w, h) => {
          if (!size) resize(w / ctx.unit, h / ctx.unit);
        });
        mat.needsUpdate = true;
      }
      return sprite;
    }
    case "text": {
      const raw = resolveBinding(node.text, {}, props);
      const text = raw === undefined || raw === null ? "" : String(raw);
      const img = textTexture(ctx.runtime.content, node, text);
      const sprite = new Sprite(
        new SpriteMaterial({ ...(img ? { map: img.texture } : {}), transparent: true }),
      );
      if (img) {
        const h = size ? size[1] : img.h / ctx.unit;
        sprite.scale.set((img.w / img.h) * h, h, 1);
      }
      return sprite;
    }
    case "shape": {
      const [w, h] = size ?? [1, 1];
      const kind = str(node.shape) ?? "rect";
      const shape = new Shape();
      if (kind === "circle" || kind === "ellipse") {
        shape.absellipse(0, 0, w / 2, h / 2, 0, Math.PI * 2, false, 0);
      } else {
        const rTok = num(obj(tokens.radius)?.[str(node.radius) ?? (kind === "rounded" ? "m" : "")]);
        const r = Math.min(
          num(node.radius) ?? (rTok !== undefined ? rTok / ctx.unit : 0),
          w / 2,
          h / 2,
        );
        const x = -w / 2;
        const y = -h / 2;
        shape.moveTo(x + r, y);
        shape.lineTo(x + w - r, y);
        if (r > 0) shape.quadraticCurveTo(x + w, y, x + w, y + r);
        shape.lineTo(x + w, y + h - r);
        if (r > 0) shape.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        shape.lineTo(x + r, y + h);
        if (r > 0) shape.quadraticCurveTo(x, y + h, x, y + h - r);
        shape.lineTo(x, y + r);
        if (r > 0) shape.quadraticCurveTo(x, y, x + r, y);
      }
      const group = new Group();
      const fill = color(tokens, resolveBinding(node.fill ?? null, {}, props) ?? undefined);
      if (fill) {
        group.add(
          new Mesh(
            new ShapeGeometry(shape, 24),
            new MeshBasicMaterial({
              color: fill.hex,
              side: DoubleSide,
              transparent: fill.alpha < 1,
              opacity: fill.alpha,
            }),
          ),
        );
      }
      const stroke = color(tokens, node.stroke);
      if (stroke) {
        group.add(
          new LineLoop(
            new BufferGeometry().setFromPoints(shape.getPoints(24)),
            new LineBasicMaterial({ color: stroke.hex }),
          ),
        );
      }
      return group;
    }
    case "mesh": {
      if (typeof node.character === "string" && characterHolder) return characterHolder(ctx, node);
      const model = str(resolveBinding(node.model, {}, props));
      if (model) return modelHolder(ctx.assets, model);
      const geo = {
        box: () => new BoxGeometry(1, 1, 1),
        sphere: () => new SphereGeometry(0.5, 32, 16),
        plane: () => new PlaneGeometry(1, 1),
        cylinder: () => new CylinderGeometry(0.5, 0.5, 1, 32),
        capsule: () => new CapsuleGeometry(0.25, 0.5, 8, 16),
      }[str(node.primitive) ?? "box"];
      if (!geo) {
        ctx.runtime.warn(`unknown mesh primitive ${JSON.stringify(node.primitive)}`);
        return undefined;
      }
      return new Mesh(geo(), meshMaterial(tokens, obj(node.material) ?? {}, tint));
    }
    case "light": {
      const c = color(tokens, node.color)?.hex ?? 0xffffff;
      const kind = str(node.light) ?? "directional";
      const intensity = num(node.intensity);
      if (kind === "ambient") return new AmbientLight(c, intensity ?? 0.6);
      if (kind === "point") return new PointLight(c, intensity ?? 10);
      return new DirectionalLight(c, intensity ?? 2);
    }
    case "camera":
      return makeCamera(node, 1);
    case "particles": {
      const count = num(node.count) ?? 40;
      return new Emitter(
        ctx.loop,
        str(node.preset),
        Math.max(1, Math.min(2000, count)),
        ctx.unit,
        true,
      );
    }
    case "slice":
    case "stack":
      ctx.runtime.warn(`node type "${type}" is UI-only; the Three adapter builds it as a group`);
      return undefined;
    default:
      return undefined;
  }
}

function meshMaterial(tokens: JsonObject, m: JsonObject, tint: ReturnType<typeof color>): Material {
  const c = color(tokens, m.color) ?? tint;
  const opacity = num(m.opacity) ?? c?.alpha ?? 1;
  const common = {
    color: c?.hex ?? 0xcccccc,
    transparent: opacity < 1,
    opacity,
    wireframe: m.wireframe === true,
  };
  if (m.unlit === true || m.type === "basic") return new MeshBasicMaterial(common);
  const emissive = color(tokens, m.emissive);
  return new MeshStandardMaterial({
    ...common,
    roughness: num(m.roughness) ?? 0.8,
    metalness: num(m.metalness) ?? 0,
    flatShading: m.flat === true,
    ...(emissive ? { emissive: emissive.hex } : {}),
  });
}

/** A camera from a `camera` node (`fov`, `ortho`, `zoom`, `size` for ortho view size). */
export function makeCamera(
  node: JsonObject,
  aspect: number,
): PerspectiveCamera | OrthographicCamera {
  if (node.ortho === true) {
    const [w, h] = pair(node.size) ?? [10 * aspect, 10];
    const cam = new OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.1, 1000);
    cam.zoom = num(node.zoom) ?? 1;
    return cam;
  }
  const cam = new PerspectiveCamera(num(node.fov) ?? 50, aspect, 0.1, 1000);
  cam.zoom = num(node.zoom) ?? 1;
  return cam;
}

/** Applies a scene file's `camera` node (transform, fov, zoom) to the game's camera. */
export function applyCamera(camera: Camera, node: JsonObject): void {
  if (node.transform) applyTransform(camera, node.transform);
  camera.scale.set(1, 1, 1);
  const p = camera as PerspectiveCamera;
  const fov = num(node.fov);
  if (p.isPerspectiveCamera && fov) p.fov = fov;
  const zoom = num(node.zoom);
  if (zoom && "zoom" in p) p.zoom = zoom;
  const target = vec(node.lookAt, 0);
  if (target) camera.lookAt(target[0], target[1], target[2]);
  (camera as PerspectiveCamera).updateProjectionMatrix?.();
}

/** Finds a descendant by `bind` or name (case-insensitive), breadth first; binds win. */
export function findNode(root: Object3D, name: string): Object3D | undefined {
  const want = name.toLowerCase();
  const queue: Object3D[] = [root];
  let byName: Object3D | undefined;
  while (queue.length > 0) {
    const o = queue.shift() as Object3D;
    const d = data(o);
    if (d.mosimBind?.toLowerCase() === want) return o;
    if (!byName && !d.mosimVisual && (d.mosimName ?? o.name).toLowerCase() === want) byName = o;
    queue.push(...o.children);
  }
  return byName;
}

/** Finds the holder built from a content file location (`file` + JSON pointer). */
export function findByOrigin(root: Object3D, file: string, pointer: string): Object3D | undefined {
  let found: Object3D | undefined;
  root.traverse((o) => {
    const origin = data(o).mosimOrigin;
    if (!found && origin?.file === file && origin.pointer === pointer) found = o;
  });
  return found;
}

/** Removes and frees everything under `root` (keeps `root`). */
export function clear(root: Object3D): void {
  for (const c of [...root.children]) {
    c.removeFromParent();
    dispose(c);
  }
}

/**
 * Builds an actor as an instance group (position it freely) around the actor's root node. The
 * instance remembers its id and props so hot reload can rebuild it in place.
 */
export function buildActor(ctx: WorldCtx, id: string, props: JsonObject = {}): Group {
  const instance = new Group();
  instance.name = id;
  const ud = data(instance);
  ud.mosimActor = id;
  ud.mosimProps = props;
  fillActor(ctx, instance);
  return instance;
}

/** (Re)builds an actor instance's contents from the current content. */
export function fillActor(ctx: WorldCtx, instance: Object3D): void {
  const ud = data(instance);
  const id = ud.mosimActor ?? "";
  clear(instance);
  const file = ctx.runtime.content.actors[id];
  const root = obj(file?.root);
  if (!file || !root) {
    ctx.runtime.warn(`no actor "${id}" (${fileOf(ctx.runtime.content, "actor", id)})`);
    return;
  }
  instance.add(
    buildNode(ctx, root, propsFor(file.props, ud.mosimProps ?? {}, {}), {
      file: fileOf(ctx.runtime.content, "actor", id),
      pointer: "/root",
    }),
  );
}

export class SceneHandle {
  constructor(
    readonly id: string,
    /** The group the scene's nodes are built into (a child of the target `THREE.Scene`). */
    readonly root: Group,
    private readonly ctx: WorldCtx,
    private readonly target: Scene,
  ) {}

  get file(): string {
    return `scenes/${this.id}.scene.json`;
  }

  /** A node by `bind` or name. */
  get(name: string): Object3D | undefined {
    return findNode(this.root, name);
  }

  /** Rebuilds the nodes, background and fog from the current content (hot reload). */
  rebuild(): void {
    clear(this.root);
    const file = this.ctx.runtime.content.scenes[this.id];
    const root = obj(file?.root);
    if (!file || !root) {
      this.ctx.runtime.warn(`no scene "${this.id}" (.mosim/content/scenes/${this.id}.scene.json)`);
      return;
    }
    const tokens = this.ctx.runtime.content.tokens;
    const env = obj(file.environment) ?? {};
    const bg = color(tokens, obj(file.camera)?.bg ?? env.bg ?? env.background);
    if (bg) this.target.background = new ThreeColor(bg.hex);
    const fog = obj(env.fog);
    const fogColor = color(tokens, fog?.color);
    if (fog && fogColor)
      this.target.fog = new Fog(fogColor.hex, num(fog.near) ?? 10, num(fog.far) ?? 100);
    const children = Array.isArray(root.children) ? root.children : [];
    children.forEach((c, i) => {
      const child = obj(c);
      if (!child) return;
      this.root.add(
        buildNode(this.ctx, child, {}, { file: this.file, pointer: `/root/children/${i}` }),
      );
    });
  }

  destroy(): void {
    clear(this.root);
    this.root.removeFromParent();
  }
}

/**
 * Builds a scene file into `target`. When `camera` is given, the file's camera node (transform,
 * fov, zoom, `lookAt`) is applied to it once, at load.
 */
export function loadScene(ctx: WorldCtx, id: string, target: Scene, camera?: Camera): SceneHandle {
  const group = new Group();
  group.name = `scene:${id}`;
  data(group).mosimScene = id;
  target.add(group);
  const handle = new SceneHandle(id, group, ctx, target);
  handle.rebuild();
  const cam = obj(ctx.runtime.content.scenes[id]?.camera);
  if (camera && cam) applyCamera(camera, cam);
  return handle;
}
