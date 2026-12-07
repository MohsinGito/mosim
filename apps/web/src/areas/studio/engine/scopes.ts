/*
 * Color scopes (plan `studio-video`, Phase 6), on the GPU: a compute pass reads the drawn frame
 * at a reduced grid and counts colors into bins, then a draw pass paints the bins into the scope's
 * own canvas. Nothing comes back to the CPU.
 * - waveform: brightness (up) across the picture (along);
 * - parade: the same for red, green and blue side by side;
 * - vector: color direction and strength (Cb/Cr), the skin line marked.
 */

export type ScopeKind = "waveform" | "parade" | "vector";

/** Grid the frame is read at. */
const GX = 384;
const GY = 216;
/** Bins: 3 × 256 wide (parade), 256 tall. */
const BW = 768;
const BH = 256;

const COMPUTE = /* wgsl */ `
@group(0) @binding(0) var frame: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> bins: array<atomic<u32>>;
@group(0) @binding(2) var<uniform> kind: vec4u;
@compute @workgroup_size(16, 8)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= ${GX}u || id.y >= ${GY}u) { return; }
  let size = textureDimensions(frame);
  let p = vec2u(id.x * size.x / ${GX}u, id.y * size.y / ${GY}u);
  let c = clamp(textureLoad(frame, p, 0).rgb, vec3f(0.0), vec3f(1.0));
  let k = kind.x;
  if (k == 0u) {
    let y = u32(dot(c, vec3f(0.2126, 0.7152, 0.0722)) * 255.0);
    let x = id.x * ${BW}u / ${GX}u;
    atomicAdd(&bins[y * ${BW}u + x], 1u);
  } else if (k == 1u) {
    let x = id.x * 256u / ${GX}u;
    for (var ch = 0u; ch < 3u; ch++) {
      let v = u32(c[ch] * 255.0);
      atomicAdd(&bins[v * ${BW}u + ch * 256u + x], 1u);
    }
  } else {
    let cb = -0.1146 * c.r - 0.3854 * c.g + 0.5 * c.b;
    let cr = 0.5 * c.r - 0.4542 * c.g - 0.0458 * c.b;
    let x = u32(clamp((cb + 0.5) * 255.0, 0.0, 255.0));
    let y = u32(clamp((0.5 - cr) * 255.0, 0.0, 255.0));
    atomicAdd(&bins[y * ${BW}u + x], 1u);
  }
}
`;

const DRAW = /* wgsl */ `
@group(0) @binding(0) var<storage, read> bins: array<u32>;
@group(0) @binding(1) var<uniform> kind: vec4u;
struct Out { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
  var q = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: Out;
  o.pos = vec4f(q[i], 0.0, 1.0);
  o.uv = vec2f((q[i].x + 1.0) * 0.5, (1.0 - q[i].y) * 0.5);
  return o;
}
fn bin(x: u32, y: u32) -> f32 { return f32(bins[min(y, 255u) * ${BW}u + min(x, ${BW - 1}u)]); }
@fragment fn fs(i: Out) -> @location(0) vec4f {
  let k = kind.x;
  let bg = vec3f(0.06, 0.06, 0.08);
  var col = bg;
  if (k == 2u) {
    // Square in the middle of the canvas, with a circle and the skin line.
    let aspect = f32(kind.y) / max(f32(kind.z), 1.0);
    var uv = i.uv;
    uv.x = (uv.x - 0.5) * aspect + 0.5;
    if (uv.x < 0.0 || uv.x > 1.0) { return vec4f(bg, 1.0); }
    let n = bin(u32(uv.x * 255.0), u32(uv.y * 255.0));
    let v = log2(1.0 + n) / 7.0;
    col = mix(bg, vec3f(0.85, 0.95, 0.9), clamp(v, 0.0, 1.0));
    let d = distance(uv, vec2f(0.5));
    if (abs(d - 0.45) < 0.003) { col = col + vec3f(0.15); }
    // Skin tones sit along this line (about 123°).
    let dir = normalize(vec2f(-0.33, -0.94));
    let rel = uv - vec2f(0.5);
    if (abs(rel.x * dir.y - rel.y * dir.x) < 0.0025 && dot(rel, dir) > 0.0) { col = col + vec3f(0.2, 0.12, 0.05); }
    return vec4f(col, 1.0);
  }
  let level = u32((1.0 - i.uv.y) * 255.0);
  if (k == 0u) {
    let n = bin(u32(i.uv.x * ${BW}.0), level);
    let v = clamp(log2(1.0 + n) / 5.0, 0.0, 1.0);
    col = mix(bg, vec3f(0.55, 1.0, 0.65), v);
  } else {
    let part = min(u32(i.uv.x * 3.0), 2u);
    let x = part * 256u + u32(fract(i.uv.x * 3.0) * 256.0);
    let n = bin(x, level);
    let v = clamp(log2(1.0 + n) / 5.0, 0.0, 1.0);
    var tint = vec3f(1.0, 0.35, 0.35);
    if (part == 1u) { tint = vec3f(0.35, 1.0, 0.45); }
    if (part == 2u) { tint = vec3f(0.4, 0.55, 1.0); }
    col = mix(bg, tint, v);
  }
  // Lines at 0, 25, 50, 75, 100%.
  let y = (1.0 - i.uv.y) * 4.0;
  if (abs(y - round(y)) < 0.012) { col = col + vec3f(0.08); }
  return vec4f(col, 1.0);
}
`;

export interface Scopes {
  /** Measures `frame` (a texture of the drawn picture) into the scope canvas. */
  run(enc: GPUCommandEncoder, frame: GPUTextureView): void;
  destroy(): void;
}

const KINDS: ScopeKind[] = ["waveform", "parade", "vector"];

export function createScopes(
  device: GPUDevice,
  canvas: OffscreenCanvas,
  kind: ScopeKind,
): Scopes | null {
  const ctx = canvas.getContext("webgpu") as GPUCanvasContext | null;
  if (!ctx) return null;
  const format = (navigator as Navigator & { gpu: GPU }).gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: "opaque" });
  const bins = device.createBuffer({ size: BW * BH * 4, usage: 0x80 | 0x8 }); // STORAGE | COPY_DST
  const params = device.createBuffer({ size: 16, usage: 0x40 | 0x8 }); // UNIFORM | COPY_DST
  const k = KINDS.indexOf(kind);
  const compute = device.createComputePipeline({
    layout: "auto",
    compute: { module: device.createShaderModule({ code: COMPUTE }), entryPoint: "main" },
  });
  const drawModule = device.createShaderModule({ code: DRAW });
  const draw = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: drawModule, entryPoint: "vs" },
    fragment: { module: drawModule, entryPoint: "fs", targets: [{ format }] },
    primitive: { topology: "triangle-list" },
  });
  const drawGroup = device.createBindGroup({
    layout: draw.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: bins } },
      { binding: 1, resource: { buffer: params } },
    ],
  });
  return {
    run(enc, frame) {
      device.queue.writeBuffer(params, 0, new Uint32Array([k, canvas.width, canvas.height, 0]));
      enc.clearBuffer(bins);
      const group = device.createBindGroup({
        layout: compute.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: frame },
          { binding: 1, resource: { buffer: bins } },
          { binding: 2, resource: { buffer: params } },
        ],
      });
      const cp = enc.beginComputePass();
      cp.setPipeline(compute);
      cp.setBindGroup(0, group);
      cp.dispatchWorkgroups(Math.ceil(GX / 16), Math.ceil(GY / 8));
      cp.end();
      const rp = enc.beginRenderPass({
        colorAttachments: [
          {
            view: ctx.getCurrentTexture().createView(),
            clearValue: { r: 0, g: 0, b: 0, a: 1 },
            loadOp: "clear",
            storeOp: "store",
          },
        ],
      });
      rp.setPipeline(draw);
      rp.setBindGroup(0, drawGroup);
      rp.draw(3);
      rp.end();
    },
    destroy() {
      bins.destroy();
      params.destroy();
    },
  };
}
