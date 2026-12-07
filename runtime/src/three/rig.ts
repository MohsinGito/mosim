/**
 * Rigged 2D characters in Three.js games (doc 19, A5): the shipped rig drawn as one dynamic
 * mesh (positions, UVs and colours rebuilt each tick) on the XY plane, facing +z, feet at the
 * holder's origin. Art pixels become world units through the character's `scale` (default
 * 1 / the world's `unit`). Moments play at the character; every beat is also dispatched on the
 * holder (`mosim:beat`, and `mosim:signal` for `signal` beats) for game code.
 */
import {
  AdditiveBlending,
  type Blending,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  MultiplyBlending,
  NormalBlending,
  type Object3D,
  SRGBColorSpace,
  Texture,
} from "three";
import type { JsonObject } from "../core/json";
import { num, str } from "../core/json";
import { asShippedRig, type BeatEvent, LiveRig } from "../core/rig/live";
import type { Blend } from "../core/rig/model";
import type { ShippedRig } from "../core/rig/shipped";
import type { WorldCtx } from "./world";

const textures = new WeakMap<ShippedRig, Texture>();

function atlasTexture(file: ShippedRig): Texture {
  let tex = textures.get(file);
  if (tex) return tex;
  tex = new Texture();
  tex.colorSpace = SRGBColorSpace;
  // Our UVs run top-down, as the image does.
  tex.flipY = false;
  textures.set(file, tex);
  if (typeof Image !== "undefined") {
    const img = new Image();
    img.onload = () => {
      const t = tex as Texture;
      t.image = img;
      t.needsUpdate = true;
    };
    img.src = file.atlas.image;
  }
  return tex;
}

const BLENDING: Record<Blend, Blending> = {
  normal: NormalBlending,
  additive: AdditiveBlending,
  multiply: MultiplyBlending,
  screen: NormalBlending,
};

/** A rig holder's live rig (`play`, `queue`, `wear`), for game code. */
export function rigOf(obj: Object3D | undefined | null): LiveRig | undefined {
  let found: LiveRig | undefined;
  obj?.traverse((o) => {
    found ??= o.userData.rig as LiveRig | undefined;
  });
  return found;
}

/** The holder for a registered rig character playing `node.clip` (default `idle`). */
export function rigHolder(ctx: WorldCtx, node: JsonObject, id: string, ch: JsonObject): Group {
  const holder = new Group();
  holder.name = "character";
  const file = asShippedRig(ctx.runtime.content.rigs[id]);
  if (!file) {
    ctx.runtime.warn(`character "${id}" has no baked rig yet (Use in game bakes it)`);
    return holder;
  }
  const live = new LiveRig(file);
  holder.userData.rig = live;
  const outfits = Array.isArray(node.outfits)
    ? node.outfits.filter((o): o is string => typeof o === "string")
    : [];
  if (outfits.length) live.wear(outfits);
  const clip = str(node.clip) ?? "idle";
  if (!live.play(clip)) ctx.runtime.warn(`character "${id}" has no move "${clip}"`);
  const speed = num(node.speed) ?? 1;

  const k = num(ch.scale) ?? 1 / (ctx.unit || 100);
  const flip = node.flipX === true || node.flip === "x" ? -1 : 1;
  const geometry = new BufferGeometry();
  const material = new MeshBasicMaterial({
    map: atlasTexture(file),
    transparent: true,
    vertexColors: true,
    side: DoubleSide,
    depthWrite: false,
  });
  const mesh = new Mesh(geometry, material);
  mesh.scale.set(k * flip, k, 1);
  mesh.frustumCulled = false;
  holder.add(mesh);

  let capacity = 0;
  let positions = new Float32Array(0);
  let uvs = new Float32Array(0);
  let colors = new Float32Array(0);
  let indices = new Uint32Array(0);
  const grow = (verts: number, tris: number) => {
    if (verts <= capacity && tris * 3 <= indices.length) return;
    capacity = Math.max(verts, capacity * 2, 64);
    positions = new Float32Array(capacity * 3);
    uvs = new Float32Array(capacity * 2);
    colors = new Float32Array(capacity * 4);
    indices = new Uint32Array(Math.max(tris * 3, indices.length * 2, 192));
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new BufferAttribute(colors, 4));
    geometry.setIndex(new BufferAttribute(indices, 1));
  };

  live.onBeat((e: BeatEvent) => {
    holder.dispatchEvent({ type: "mosim:beat", beat: e, character: id } as never);
    if (e.kind === "moment") ctx.moment?.(e.value, holder);
    else if (e.kind === "signal")
      holder.dispatchEvent({
        type: "mosim:signal",
        signal: e.value,
        move: e.move,
        character: id,
      } as never);
  });

  const off = ctx.loop.onTick((dt) => {
    if (!holder.parent) {
      off();
      geometry.dispose();
      material.dispose();
      return;
    }
    const list = live.update(Math.min(0.1, dt * speed));
    let verts = 0;
    let tris = 0;
    let blend: Blend = "normal";
    for (const c of list) {
      if (c.kind !== "draw") continue;
      verts += c.positions.length / 2;
      tris += c.triangles.length / 3;
      if (c.blend !== "normal") blend = c.blend;
    }
    grow(verts, tris);
    let v = 0;
    let t = 0;
    for (const c of list) {
      if (c.kind !== "draw") continue;
      const n = c.positions.length / 2;
      const [r, g, b, a] = c.color;
      for (let i = 0; i < n; i++) {
        positions[(v + i) * 3] = c.positions[i * 2] ?? 0;
        positions[(v + i) * 3 + 1] = c.positions[i * 2 + 1] ?? 0;
        positions[(v + i) * 3 + 2] = 0;
        uvs[(v + i) * 2] = c.uvs[i * 2] ?? 0;
        uvs[(v + i) * 2 + 1] = c.uvs[i * 2 + 1] ?? 0;
        colors.set([r, g, b, a], (v + i) * 4);
      }
      for (let j = 0; j < c.triangles.length; j++) indices[t + j] = v + (c.triangles[j] ?? 0);
      v += n;
      t += c.triangles.length;
    }
    // One mesh, one blend: the body's (pieces that add light are rare on bodies).
    material.blending = BLENDING[blend];
    for (const name of ["position", "uv", "color"]) {
      const attr = geometry.getAttribute(name);
      if (attr) attr.needsUpdate = true;
    }
    const index = geometry.getIndex();
    if (index) index.needsUpdate = true;
    geometry.setDrawRange(0, t);
  });
  return holder;
}
