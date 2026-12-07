import {
  type BlendMode,
  type Compositor,
  type CompositorOptions,
  type DrawLayer,
  expandBlends,
  type Lut,
  layered,
  type Picture,
} from "./compositor";
import {
  fxKey,
  LAYER_VECS,
  needsPasses,
  wgslEffects,
  wgslPass,
  withoutSamples,
} from "./effects/shader";
import type { EffectDef } from "./effects/types";
import { layerFx, layerUniforms, UNIFORM_FLOATS, WGSL_SHADE } from "./layout";
import { createScopes, type Scopes } from "./scopes";

/*
 * The WebGPU compositor: one pass, one draw per layer, premultiplied alpha. Each mix of effects
 * gets its own pipeline (built the first time it's drawn, then kept).
 */

const SLOT = 512;
// WebGPU flag values (the constants aren't in every TypeScript lib yet).
const STAGE = { VERTEX: 1, FRAGMENT: 2 };
const BUF = { COPY_DST: 0x8, UNIFORM: 0x40 };
const TEX = { COPY_SRC: 0x1, COPY_DST: 0x2, TEXTURE_BINDING: 0x4, RENDER_ATTACHMENT: 0x10 };
const MAX_LAYERS = 64;
const FX_VECS_TOTAL = LAYER_VECS - 8;

const common = /* wgsl */ `
struct Layer { m0: vec4f, m1: vec4f, uvr: vec4f, look: vec4f, fx: vec4f, size: vec4f, tint: vec4f, misc: vec4f, e: array<vec4f, ${FX_VECS_TOTAL}> };
@group(0) @binding(0) var s: sampler;
@group(0) @binding(2) var<uniform> u: Layer;
@group(0) @binding(3) var lutTex: texture_3d<f32>;
@group(0) @binding(4) var maskTex: texture_2d<f32>;
struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f, @location(1) base: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
  var c = array<vec2f, 4>(vec2f(-0.5, -0.5), vec2f(0.5, -0.5), vec2f(-0.5, 0.5), vec2f(0.5, 0.5));
  let p = c[i];
  var o: Out;
  o.pos = vec4f(u.m0.x * p.x + u.m0.y * p.y + u.m0.z, u.m1.x * p.x + u.m1.y * p.y + u.m1.z, 0.0, 1.0);
  o.base = p + vec2f(0.5);
  o.uv = u.uvr.xy + o.base * u.uvr.zw;
  return o;
}
${WGSL_SHADE}
`;

const shaderCode = (external: boolean, fx: string) => /* wgsl */ `${common}
@group(0) @binding(1) var t: ${external ? "texture_external" : "texture_2d<f32>"};
fn tap0(uv: vec2f) -> vec4f {
  ${
    external
      ? "return textureSampleBaseClampToEdge(t, s, uv);"
      : `let c = textureSampleLevel(t, s, clamp(uv, vec2f(0.0), vec2f(1.0)), 0.0);
  // A drawn frame (a group, what's under an adjustment layer) is premultiplied.
  if (u.misc.y > 0.5 && c.a > 0.0) { return vec4f(c.rgb / c.a, c.a); }
  return c;`
  }
}
${fx}
@fragment fn fs(i: Out) -> @location(0) vec4f {
  var o = shade(fx(i.uv, i.base), i.base, u);
  // A mask: its alpha, across the picture (across the frame for a drawn frame).
  if (u.misc.z > 0.5) {
    let muv = select(i.uv, i.base, u.misc.y > 0.5);
    o = o * textureSampleLevel(maskTex, s, clamp(muv, vec2f(0.0), vec2f(1.0)), 0.0).a;
  }
  return o;
}
struct POut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn pvs(@builtin(vertex_index) i: u32) -> POut {
  var q = array<vec2f, 4>(vec2f(0.0, 0.0), vec2f(1.0, 0.0), vec2f(0.0, 1.0), vec2f(1.0, 1.0));
  let b = q[i];
  var o: POut;
  o.pos = vec4f(b.x * 2.0 - 1.0, 1.0 - b.y * 2.0, 0.0, 1.0);
  o.uv = b;
  return o;
}
@fragment fn pfs(i: POut) -> @location(0) vec4f { return fx(i.uv, i.uv); }`;

/** Blending per mode, premultiplied. */
const BLENDS: Record<BlendMode, GPUBlendState> = {
  normal: {
    color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
  },
  multiply: {
    color: { srcFactor: "dst", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
  },
  screen: {
    color: { srcFactor: "one", dstFactor: "one-minus-src" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
  },
  add: {
    color: { srcFactor: "one", dstFactor: "one" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
  },
};

export async function createGpuCompositor(
  canvas: OffscreenCanvas,
  onError: (message: string) => void = () => {},
  options: CompositorOptions = {},
): Promise<Compositor | null> {
  const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
  if (!gpu) return null;
  const adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const ctx = canvas.getContext("webgpu") as GPUCanvasContext | null;
  if (!ctx) return null;
  const format = gpu.getPreferredCanvasFormat();
  // Texture binding too: the scopes read the drawn frame; copies in: groups draw off screen.
  ctx.configure({
    device,
    format,
    alphaMode: options.transparent ? "premultiplied" : "opaque",
    usage: TEX.RENDER_ATTACHMENT | TEX.TEXTURE_BINDING | TEX.COPY_DST,
  });
  let scopes: Scopes | null = null;
  let scopeAt = 0;

  const visibility = STAGE.VERTEX | STAGE.FRAGMENT;
  const layout = (tex: GPUBindGroupLayoutEntry) =>
    device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: STAGE.FRAGMENT, sampler: {} },
        tex,
        {
          binding: 2,
          visibility,
          buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: UNIFORM_FLOATS * 4 },
        },
        { binding: 3, visibility: STAGE.FRAGMENT, texture: { viewDimension: "3d" } },
        { binding: 4, visibility: STAGE.FRAGMENT, texture: {} },
      ],
    });
  const extLayout = layout({ binding: 1, visibility: STAGE.FRAGMENT, externalTexture: {} });
  const flatLayout = layout({ binding: 1, visibility: STAGE.FRAGMENT, texture: {} });
  const pipelines = new Map<string, GPURenderPipeline>();
  /** Mixes whose shader failed: drawn without their effects. */
  const broken = new Set<string>();
  const pipelineFor = (
    external: boolean,
    all: readonly EffectDef[],
    mode: BlendMode = "normal",
  ): GPURenderPipeline => {
    let list = all;
    if (broken.has(fxKey(list))) list = [];
    const key = `${external ? "e" : "f"}|${mode}|${fxKey(list)}`;
    let p = pipelines.get(key);
    if (!p) {
      const fk = fxKey(list);
      device.pushErrorScope("validation");
      const module = device.createShaderModule({ code: shaderCode(external, wgslEffects(list)) });
      void device.popErrorScope().then((err) => {
        if (!err || !fk) return;
        broken.add(fk);
        pipelines.delete(key);
        onError(`The effects ${fk} couldn't be drawn: ${err.message}`);
      });
      p = device.createRenderPipeline({
        layout: device.createPipelineLayout({
          bindGroupLayouts: [external ? extLayout : flatLayout],
        }),
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fs", targets: [{ format, blend: BLENDS[mode] }] },
        primitive: { topology: "triangle-strip" },
      });
      pipelines.set(key, p);
    }
    return p;
  };
  // One pass per reading effect when a layer has several (see `needsPasses`).
  const passPipes = new Map<string, GPURenderPipeline>();
  const passPipe = (external: boolean, e: EffectDef, k: number) => {
    const key = `${external ? "e" : "f"}|${e.id}|${k}`;
    let p = passPipes.get(key);
    if (!p) {
      const module = device.createShaderModule({ code: shaderCode(external, wgslPass(e, k)) });
      p = device.createRenderPipeline({
        layout: device.createPipelineLayout({
          bindGroupLayouts: [external ? extLayout : flatLayout],
        }),
        vertex: { module, entryPoint: "pvs" },
        fragment: { module, entryPoint: "pfs", targets: [{ format: "rgba8unorm" }] },
        primitive: { topology: "triangle-strip" },
      });
      passPipes.set(key, p);
    }
    return p;
  };
  const passTex = new Map<string, GPUTexture>();
  const passTarget = (slot: number, n: number, w: number, h: number) => {
    const key = `${slot}|${n}`;
    let t = passTex.get(key);
    if (!t || t.width !== w || t.height !== h) {
      t?.destroy();
      t = device.createTexture({
        size: [w, h],
        format: "rgba8unorm",
        usage: TEX.TEXTURE_BINDING | TEX.RENDER_ATTACHMENT,
      });
      passTex.set(key, t);
    }
    return t;
  };
  const filter = options.nearest ? "nearest" : "linear";
  const sampler = device.createSampler({ magFilter: filter, minFilter: filter });
  const uniforms = device.createBuffer({
    size: SLOT * MAX_LAYERS,
    usage: BUF.UNIFORM | BUF.COPY_DST,
  });
  const staging = new Float32Array((SLOT / 4) * MAX_LAYERS);
  const white = device.createTexture({
    size: [1, 1],
    format: "rgba8unorm",
    usage: TEX.TEXTURE_BINDING | TEX.COPY_DST,
  });
  device.queue.writeTexture({ texture: white }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);

  // Color tables, by key; a 2³ identity table when a layer has none.
  const luts = new Map<string, GPUTextureView>();
  const lutView = (lut: Lut | undefined): GPUTextureView => {
    const key = lut?.key ?? "";
    let v = luts.get(key);
    if (!v) {
      const size = lut?.size ?? 2;
      const data =
        lut?.data ??
        new Uint8Array([
          0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0, 255, 0, 0, 255, 255, 255, 0,
          255, 255, 0, 255, 255, 255, 255, 255, 255, 255,
        ]);
      const tex = device.createTexture({
        size: [size, size, size],
        dimension: "3d",
        format: "rgba8unorm",
        usage: TEX.TEXTURE_BINDING | TEX.COPY_DST,
      });
      device.queue.writeTexture(
        { texture: tex },
        data as Uint8Array<ArrayBuffer>,
        { bytesPerRow: size * 4, rowsPerImage: size },
        [size, size, size],
      );
      v = tex.createView({ dimension: "3d" });
      luts.set(key, v);
    }
    return v;
  };

  // Pictures that aren't video frames are copied to a texture once.
  const textures = new Map<Picture, GPUTexture>();
  const groups = new Map<string, GPUBindGroup>();
  const flatGroup = (
    tex: GPUTexture,
    texKey: string,
    lut: Lut | undefined,
    mask: GPUTexture = white,
  ) => {
    const k = `${texKey}|${lut?.key ?? ""}|${idOf(mask)}`;
    let g = groups.get(k);
    if (!g) {
      g = device.createBindGroup({
        layout: flatLayout,
        entries: [
          { binding: 0, resource: sampler },
          { binding: 1, resource: tex.createView() },
          { binding: 2, resource: { buffer: uniforms, size: UNIFORM_FLOATS * 4 } },
          { binding: 3, resource: lutView(lut) },
          { binding: 4, resource: mask.createView() },
        ],
      });
      groups.set(k, g);
    }
    return g;
  };
  let texIds = 0;
  const texId = new WeakMap<GPUTexture, number>();
  const idOf = (t: GPUTexture) => {
    let id = texId.get(t);
    if (id === undefined) {
      id = ++texIds;
      texId.set(t, id);
    }
    return String(id);
  };
  const textureOf = (p: ImageBitmap | OffscreenCanvas) => {
    let tex = textures.get(p);
    if (!tex) {
      tex = device.createTexture({
        size: [p.width, p.height],
        format: "rgba8unorm",
        usage: TEX.TEXTURE_BINDING | TEX.COPY_DST | TEX.RENDER_ATTACHMENT,
      });
      device.queue.copyExternalImageToTexture(
        { source: p },
        { texture: tex, premultipliedAlpha: false },
        [p.width, p.height],
      );
      textures.set(p, tex);
    }
    return tex;
  };

  const maskOf = (l: DrawLayer) => (l.mask ? textureOf(l.mask) : white);

  // Off-screen frames for groups and adjustment layers: one per depth, and its copy.
  const frames = new Map<string, GPUTexture>();
  const frameTex = (key: string, w: number, h: number) => {
    let t = frames.get(key);
    if (!t || t.width !== w || t.height !== h) {
      if (t) {
        const id = idOf(t);
        for (const k of [...groups.keys()]) if (k.startsWith(`${id}|`)) groups.delete(k);
        t.destroy();
      }
      t = device.createTexture({
        size: [w, h],
        format,
        usage: TEX.TEXTURE_BINDING | TEX.RENDER_ATTACHMENT | TEX.COPY_SRC | TEX.COPY_DST,
      });
      frames.set(key, t);
    }
    return t;
  };

  let width = canvas.width;
  let height = canvas.height;
  return {
    backend: "webgpu",
    resize(w, h, scale = 1) {
      width = w;
      height = h;
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
    },
    draw(all) {
      const list = expandBlends(all).slice(0, MAX_LAYERS);
      list.forEach((l, i) => {
        const drawn = l.kind === "close" || l.kind === "below";
        layerUniforms(
          staging,
          i * (SLOT / 4),
          width,
          height,
          l.w,
          l.h,
          l.fit,
          l.look,
          l.tint,
          drawn,
          !!l.mask,
        );
      });
      if (list.length) device.queue.writeBuffer(uniforms, 0, staging, 0, (list.length * SLOT) / 4);
      const enc = device.createCommandEncoder();
      // Layers with several reading effects: each read is its own pass into a texture first.
      const passed = list.map((l, i) => {
        const fx = layerFx(l.look);
        if (!needsPasses(fx) || !l.picture) return null;
        const big = Math.max(l.w, l.h);
        const k = Math.min(1, Math.max(canvas.width, canvas.height) / Math.max(1, big));
        const w = Math.max(1, Math.round(l.w * k));
        const h = Math.max(1, Math.round(l.h * k));
        const p = l.picture;
        const frame = typeof VideoFrame !== "undefined" && p instanceof VideoFrame ? p : null;
        let src: GPUTextureView | null = frame ? null : textureOf(p as ImageBitmap).createView();
        let out: GPUTexture | null = null;
        let n = 0;
        fx.forEach((e, idx) => {
          if (!e.sample) return;
          const target = passTarget(i, n % 2, w, h);
          const external = !src && !!frame;
          const group = device.createBindGroup({
            layout: external ? extLayout : flatLayout,
            entries: [
              { binding: 0, resource: sampler },
              {
                binding: 1,
                resource:
                  external && frame
                    ? device.importExternalTexture({ source: frame })
                    : (src as GPUTextureView),
              },
              { binding: 2, resource: { buffer: uniforms, size: UNIFORM_FLOATS * 4 } },
              { binding: 3, resource: lutView(l.lut) },
              { binding: 4, resource: white.createView() },
            ],
          });
          const pp = enc.beginRenderPass({
            colorAttachments: [
              {
                view: target.createView(),
                clearValue: { r: 0, g: 0, b: 0, a: 0 },
                loadOp: "clear",
                storeOp: "store",
              },
            ],
          });
          pp.setPipeline(passPipe(external, e, idx));
          pp.setBindGroup(0, group, [i * SLOT]);
          pp.draw(4);
          pp.end();
          src = target.createView();
          out = target;
          n++;
        });
        return out as GPUTexture | null;
      });
      const drawLayer = (pass: GPURenderPassEncoder, l: DrawLayer, i: number) => {
        const offset = i * SLOT;
        const p = l.picture;
        const pre = passed[i];
        if (pre) {
          const group = device.createBindGroup({
            layout: flatLayout,
            entries: [
              { binding: 0, resource: sampler },
              { binding: 1, resource: pre.createView() },
              { binding: 2, resource: { buffer: uniforms, size: UNIFORM_FLOATS * 4 } },
              { binding: 3, resource: lutView(l.lut) },
              { binding: 4, resource: maskOf(l).createView() },
            ],
          });
          pass.setPipeline(pipelineFor(false, withoutSamples(layerFx(l.look)), l.blend));
          pass.setBindGroup(0, group, [offset]);
        } else if (p && typeof VideoFrame !== "undefined" && p instanceof VideoFrame) {
          const group = device.createBindGroup({
            layout: extLayout,
            entries: [
              { binding: 0, resource: sampler },
              { binding: 1, resource: device.importExternalTexture({ source: p }) },
              { binding: 2, resource: { buffer: uniforms, size: UNIFORM_FLOATS * 4 } },
              { binding: 3, resource: lutView(l.lut) },
              { binding: 4, resource: maskOf(l).createView() },
            ],
          });
          pass.setPipeline(pipelineFor(true, layerFx(l.look), l.blend));
          pass.setBindGroup(0, group, [offset]);
        } else {
          const tex = p ? textureOf(p as ImageBitmap | OffscreenCanvas) : white;
          pass.setPipeline(pipelineFor(false, layerFx(l.look), l.blend));
          pass.setBindGroup(0, flatGroup(tex, idOf(tex), l.lut, maskOf(l)), [offset]);
        }
        pass.draw(4);
      };
      const begin = (view: GPUTextureView, clear: GPUColor | null) =>
        enc.beginRenderPass({
          colorAttachments: [
            clear
              ? { view, clearValue: clear, loadOp: "clear", storeOp: "store" }
              : { view, loadOp: "load", storeOp: "store" },
          ],
        });
      const black = { r: 0, g: 0, b: 0, a: options.transparent ? 0 : 1 };
      if (!layered(list)) {
        const pass = begin(ctx.getCurrentTexture().createView(), black);
        list.forEach((l, i) => {
          drawLayer(pass, l, i);
        });
        pass.end();
      } else {
        // Groups and adjustment layers: draw off screen, a frame per group depth.
        const W = canvas.width;
        const H = canvas.height;
        const drawFrame = (
          pass: GPURenderPassEncoder,
          tex: GPUTexture,
          l: DrawLayer,
          i: number,
        ) => {
          pass.setPipeline(pipelineFor(false, layerFx(l.look), l.blend));
          pass.setBindGroup(0, flatGroup(tex, idOf(tex), l.lut, maskOf(l)), [i * SLOT]);
          pass.draw(4);
        };
        let depth = 0;
        let target = frameTex("0", W, H);
        let pass = begin(target.createView(), black);
        list.forEach((l, i) => {
          if (l.kind === "open") {
            pass.end();
            depth++;
            target = frameTex(String(depth), W, H);
            pass = begin(target.createView(), { r: 0, g: 0, b: 0, a: 0 });
          } else if (l.kind === "close") {
            pass.end();
            const inside = target;
            depth--;
            target = frameTex(String(depth), W, H);
            pass = begin(target.createView(), null);
            drawFrame(pass, inside, l, i);
          } else if (l.kind === "below") {
            pass.end();
            const copy = frameTex(`${depth}c`, W, H);
            enc.copyTextureToTexture({ texture: target }, { texture: copy }, [W, H]);
            pass = begin(target.createView(), null);
            drawFrame(pass, copy, l, i);
          } else drawLayer(pass, l, i);
        });
        pass.end();
        enc.copyTextureToTexture({ texture: target }, { texture: ctx.getCurrentTexture() }, [W, H]);
      }
      // Scopes at most ten times a second.
      const now = performance.now();
      if (scopes && now - scopeAt > 100) {
        scopeAt = now;
        scopes.run(enc, ctx.getCurrentTexture().createView());
      }
      device.queue.submit([enc.finish()]);
    },
    scopes(target, kind) {
      scopes?.destroy();
      scopes = target ? createScopes(device, target, kind) : null;
      scopeAt = 0;
      return true;
    },
    refresh(p) {
      const tex = textures.get(p);
      if (!tex || (typeof VideoFrame !== "undefined" && p instanceof VideoFrame)) return;
      const pic = p as ImageBitmap | OffscreenCanvas;
      if (tex.width !== pic.width || tex.height !== pic.height) {
        const id = idOf(tex);
        for (const k of [...groups.keys()])
          if (k.startsWith(`${id}|`) || k.endsWith(`|${id}`)) groups.delete(k);
        tex.destroy();
        textures.delete(p);
        return;
      }
      device.queue.copyExternalImageToTexture(
        { source: pic },
        { texture: tex, premultipliedAlpha: false },
        [pic.width, pic.height],
      );
    },
    forget(p) {
      const tex = textures.get(p);
      if (tex) {
        const id = idOf(tex);
        for (const k of [...groups.keys()])
          if (k.startsWith(`${id}|`) || k.endsWith(`|${id}`)) groups.delete(k);
        tex.destroy();
        textures.delete(p);
      }
    },
    destroy() {
      scopes?.destroy();
      for (const tex of passTex.values()) tex.destroy();
      for (const tex of frames.values()) tex.destroy();
      for (const tex of textures.values()) tex.destroy();
      textures.clear();
      groups.clear();
      uniforms.destroy();
      white.destroy();
      device.destroy();
    },
  };
}
