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
  glslEffects,
  glslPass,
  LAYER_VECS,
  needsPasses,
  withoutSamples,
} from "./effects/shader";
import { GLSL_SHADE, layerFx, layerUniforms, UNIFORM_FLOATS } from "./layout";

/*
 * The WebGL2 compositor: the same shading and effects as WebGPU, for machines without it (and
 * for exports and stills, which read the picture back). One program per mix of effects.
 */

const FX_VECS_TOTAL = LAYER_VECS - 8;

const VS = /* glsl */ `#version 300 es
uniform vec4 u_m0, u_m1, u_uvr;
out vec2 v_uv;
out vec2 v_base;
void main() {
  vec2 c[4] = vec2[4](vec2(-0.5, -0.5), vec2(0.5, -0.5), vec2(-0.5, 0.5), vec2(0.5, 0.5));
  vec2 p = c[gl_VertexID];
  gl_Position = vec4(u_m0.x * p.x + u_m0.y * p.y + u_m0.z, u_m1.x * p.x + u_m1.y * p.y + u_m1.z, 0.0, 1.0);
  v_base = p + 0.5;
  v_uv = u_uvr.xy + v_base * u_uvr.zw;
}`;

/** A pass over a whole texture (row 0 at the bottom, as WebGL fills textures). */
const PASS_VS = /* glsl */ `#version 300 es
out vec2 v_uv;
out vec2 v_base;
void main() {
  vec2 c[4] = vec2[4](vec2(0.0, 0.0), vec2(1.0, 0.0), vec2(0.0, 1.0), vec2(1.0, 1.0));
  vec2 b = c[gl_VertexID];
  gl_Position = vec4(b.x * 2.0 - 1.0, b.y * 2.0 - 1.0, 0.0, 1.0);
  v_uv = b;
  v_base = b;
}`;

const fs = (fx: string, pass = false) => /* glsl */ `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler2D u_tex;
uniform sampler3D u_lut;
uniform sampler2D u_mask;
uniform vec4 u_uvr, u_look, u_fx, u_size, u_tint, u_misc;
uniform vec4 u_e[${FX_VECS_TOTAL}];
in vec2 v_uv;
in vec2 v_base;
out vec4 o;
${GLSL_SHADE}
vec4 tap0(vec2 uv) {
  vec4 c = texture(u_tex, clamp(uv, 0.0, 1.0));
  // A drawn frame (a group, what's under an adjustment layer) is premultiplied.
  if (u_misc.y > 0.5 && c.a > 0.0) c.rgb /= c.a;
  return c;
}
${fx}
void main() {
  o = ${pass ? "fx(v_uv, v_base)" : "shade(fx(v_uv, v_base), v_base)"};
  ${pass ? "" : "if (u_misc.z > 0.5) o *= texture(u_mask, clamp(u_misc.y > 0.5 ? v_base : v_uv, 0.0, 1.0)).a;"}
}`;

const NAMES = ["u_m0", "u_m1", "u_uvr", "u_look", "u_fx", "u_size", "u_tint", "u_misc"] as const;

interface Program {
  prog: WebGLProgram;
  loc: (WebGLUniformLocation | null)[];
  effects: WebGLUniformLocation | null;
}

/** [src color, dst color] blend factors per mode (alpha always over), premultiplied. */
const BLENDS: Record<BlendMode, [number, number]> = {
  normal: [1, 0x0303], // ONE, ONE_MINUS_SRC_ALPHA
  multiply: [0x0306, 0x0303], // DST_COLOR, ONE_MINUS_SRC_ALPHA
  screen: [1, 0x0301], // ONE, ONE_MINUS_SRC_COLOR
  add: [1, 1], // ONE, ONE
};

export function createGlCompositor(
  canvas: OffscreenCanvas,
  onError: (message: string) => void = () => {},
  options: CompositorOptions = {},
): Compositor | null {
  const gl = canvas.getContext("webgl2", {
    alpha: !!options.transparent,
    antialias: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    desynchronized: true,
  }) as WebGL2RenderingContext | null;
  if (!gl) return null;
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type) as WebGLShader;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "");
    return s;
  };
  const vs = shader(gl.VERTEX_SHADER, VS);
  const passVs = shader(gl.VERTEX_SHADER, PASS_VS);
  const programs = new Map<string, Program>();
  const broken = new Set<string>();
  let current: Program | null = null;
  const programFor = (key: string, code: () => string, pass = false): Program => {
    let p = programs.get(key);
    if (!p) {
      const prog = gl.createProgram() as WebGLProgram;
      gl.attachShader(prog, pass ? passVs : vs);
      gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, fs(code(), pass)));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
        throw new Error(gl.getProgramInfoLog(prog) ?? "");
      // biome-ignore lint/correctness/useHookAtTopLevel: WebGL, not a React hook
      gl.useProgram(prog);
      gl.uniform1i(gl.getUniformLocation(prog, "u_tex"), 0);
      gl.uniform1i(gl.getUniformLocation(prog, "u_lut"), 1);
      gl.uniform1i(gl.getUniformLocation(prog, "u_mask"), 2);
      p = {
        prog,
        loc: NAMES.map((n) => gl.getUniformLocation(prog, n)),
        effects: gl.getUniformLocation(prog, "u_e"),
      };
      programs.set(key, p);
      current = p;
    }
    if (current !== p) {
      // biome-ignore lint/correctness/useHookAtTopLevel: WebGL, not a React hook
      gl.useProgram(p.prog);
      current = p;
    }
    return p;
  };
  gl.bindVertexArray(gl.createVertexArray());
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);

  const newTexture = () => {
    const t = gl.createTexture() as WebGLTexture;
    gl.bindTexture(gl.TEXTURE_2D, t);
    const f = options.nearest ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const white = newTexture();
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA,
    1,
    1,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    new Uint8Array([255, 255, 255, 255]),
  );
  // Color tables by key; a 2³ identity table when a layer has none.
  const luts = new Map<string, WebGLTexture>();
  const bindLut = (lut: Lut | undefined) => {
    const key = lut?.key ?? "";
    let t = luts.get(key);
    gl.activeTexture(gl.TEXTURE1);
    if (!t) {
      t = gl.createTexture() as WebGLTexture;
      gl.bindTexture(gl.TEXTURE_3D, t);
      for (const [k, v] of [
        [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
        [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE],
      ] as const)
        gl.texParameteri(gl.TEXTURE_3D, k, v);
      const size = lut?.size ?? 2;
      const data =
        lut?.data ??
        new Uint8Array([
          0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0, 255, 0, 0, 255, 255, 255, 0,
          255, 255, 0, 255, 255, 255, 255, 255, 255, 255,
        ]);
      gl.texImage3D(
        gl.TEXTURE_3D,
        0,
        gl.RGBA8,
        size,
        size,
        size,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        data,
      );
      luts.set(key, t);
    } else gl.bindTexture(gl.TEXTURE_3D, t);
    gl.activeTexture(gl.TEXTURE0);
  };
  // Pass targets (two per layer slot, swapped) for layers with several reading effects.
  const fbo = gl.createFramebuffer();
  const passTex = new Map<string, { t: WebGLTexture; w: number; h: number }>();
  const passTarget = (slot: number, n: number, w: number, h: number) => {
    const key = `${slot}|${n}`;
    let hit = passTex.get(key);
    if (!hit || hit.w !== w || hit.h !== h) {
      if (hit) gl.deleteTexture(hit.t);
      const t = newTexture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      hit = { t, w, h };
      passTex.set(key, hit);
    }
    return hit.t;
  };
  const setUniforms = (prog: Program) => {
    prog.loc.forEach((at, k) => {
      gl.uniform4fv(at, u.subarray(k * 4, k * 4 + 4));
    });
    gl.uniform4fv(prog.effects, u.subarray(32, 32 + FX_VECS_TOTAL * 4));
  };
  // Video frames change every draw: one texture per layer slot, refilled.
  const slots: WebGLTexture[] = [];
  const still = new Map<Picture, WebGLTexture>();
  const u = new Float32Array(UNIFORM_FLOATS);
  /** A still picture's texture, made once (bound on the active unit). */
  const stillTex = (p: ImageBitmap | OffscreenCanvas) => {
    let t = still.get(p);
    if (!t) {
      t = newTexture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p);
      still.set(p, t);
    } else gl.bindTexture(gl.TEXTURE_2D, t);
    return t;
  };
  /** Binds a layer's mask (or white) on unit 2. */
  const bindMask = (l: DrawLayer) => {
    gl.activeTexture(gl.TEXTURE2);
    if (l.mask) stillTex(l.mask);
    else gl.bindTexture(gl.TEXTURE_2D, white);
    gl.activeTexture(gl.TEXTURE0);
  };
  // Off-screen frames for groups and adjustment layers: one per depth, and its copy.
  const frames = new Map<
    string,
    { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number }
  >();
  const frameAt = (key: string, w: number, h: number) => {
    let f = frames.get(key);
    if (!f || f.w !== w || f.h !== h) {
      if (f) {
        gl.deleteTexture(f.tex);
        gl.deleteFramebuffer(f.fbo);
      }
      const tex = newTexture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer() as WebGLFramebuffer;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      f = { tex, fbo: fb, w, h };
      frames.set(key, f);
    }
    return f;
  };
  let width = canvas.width;
  let height = canvas.height;

  return {
    backend: "webgl2",
    resize(w, h, scale = 1) {
      width = w;
      height = h;
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
    },
    draw(all) {
      const layers = expandBlends(all);
      const W = canvas.width;
      const H = canvas.height;
      /** Where layers draw now (`null` = the canvas). */
      let target: WebGLFramebuffer | null = null;
      const bindTarget = () => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target);
        gl.viewport(0, 0, W, H);
      };
      const drawLayer = (l: DrawLayer, i: number, frame?: WebGLTexture) => {
        let list = layerFx(l.look);
        bindLut(l.lut);
        const p = frame ? null : l.picture;
        let src = white;
        if (frame) {
          src = frame;
          gl.bindTexture(gl.TEXTURE_2D, frame);
        } else if (!p) gl.bindTexture(gl.TEXTURE_2D, white);
        else if (typeof VideoFrame !== "undefined" && p instanceof VideoFrame) {
          slots[i] ??= newTexture();
          src = slots[i] as WebGLTexture;
          gl.bindTexture(gl.TEXTURE_2D, src);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p);
        } else {
          src = stillTex(p as ImageBitmap | OffscreenCanvas);
        }
        // A drawn frame has its first row at the bottom (as WebGL renders): read it upside down.
        const look = frame
          ? { ...l.look, transform: { ...l.look.transform, flipY: !l.look.transform.flipY } }
          : l.look;
        layerUniforms(u, 0, width, height, l.w, l.h, l.fit, look, l.tint, !!frame, !!l.mask);
        bindMask(l);
        // Several reading effects: each read is its own pass into a texture first.
        if (p && needsPasses(list) && !broken.has(fxKey(list))) {
          const k = Math.min(1, Math.max(W, H) / Math.max(1, l.w, l.h));
          const w = Math.max(1, Math.round(l.w * k));
          const h = Math.max(1, Math.round(l.h * k));
          gl.disable(gl.BLEND);
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          gl.viewport(0, 0, w, h);
          let n = 0;
          try {
            list.forEach((e, idx) => {
              if (!e.sample) return;
              const target = passTarget(i, n % 2, w, h);
              gl.framebufferTexture2D(
                gl.FRAMEBUFFER,
                gl.COLOR_ATTACHMENT0,
                gl.TEXTURE_2D,
                target,
                0,
              );
              gl.bindTexture(gl.TEXTURE_2D, src);
              const prog = programFor(`pass|${e.id}|${idx}`, () => glslPass(e, idx), true);
              setUniforms(prog);
              gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
              src = target;
              n++;
            });
          } catch (e) {
            broken.add(fxKey(list));
            onError(`The effects ${fxKey(list)} couldn't be drawn: ${(e as Error).message}`);
          }
          bindTarget();
          gl.bindTexture(gl.TEXTURE_2D, src);
          gl.enable(gl.BLEND);
          if (!broken.has(fxKey(list))) list = withoutSamples(list);
        }
        if (broken.has(fxKey(list))) list = [];
        let prog: Program;
        try {
          prog = programFor(fxKey(list), () => glslEffects(list));
        } catch (e) {
          // A mix whose shader fails is drawn without its effects.
          broken.add(fxKey(list));
          onError(`The effects ${fxKey(list)} couldn't be drawn: ${(e as Error).message}`);
          prog = programFor("", () => glslEffects([]));
        }
        setUniforms(prog);
        const [sf, df] = BLENDS[l.blend ?? "normal"];
        if (l.blend && l.blend !== "normal")
          gl.blendFuncSeparate(sf, df, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        if (l.blend && l.blend !== "normal") gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      };
      if (!layered(layers)) {
        bindTarget();
        gl.clearColor(0, 0, 0, options.transparent ? 0 : 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        layers.forEach((l, i) => {
          drawLayer(l, i);
        });
        return;
      }
      // Groups and adjustment layers: draw off screen, a frame per group depth.
      let depth = 0;
      let at = frameAt("0", W, H);
      target = at.fbo;
      bindTarget();
      gl.clearColor(0, 0, 0, options.transparent ? 0 : 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      layers.forEach((l, i) => {
        if (l.kind === "open") {
          depth++;
          at = frameAt(String(depth), W, H);
          target = at.fbo;
          bindTarget();
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
        } else if (l.kind === "close") {
          const inside = at.tex;
          depth--;
          at = frameAt(String(depth), W, H);
          target = at.fbo;
          bindTarget();
          drawLayer(l, i, inside);
        } else if (l.kind === "below") {
          const copy = frameAt(`${depth}c`, W, H).tex;
          bindTarget();
          gl.bindTexture(gl.TEXTURE_2D, copy);
          gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, W, H);
          drawLayer(l, i, copy);
        } else drawLayer(l, i);
      });
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, at.fbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    },
    refresh(p) {
      const t = still.get(p);
      if (!t) return;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, p as ImageBitmap);
    },
    forget(p) {
      const t = still.get(p);
      if (t) {
        gl.deleteTexture(t);
        still.delete(p);
      }
    },
    destroy() {
      for (const t of [...still.values(), ...slots, white, ...luts.values()]) gl.deleteTexture(t);
      for (const { t } of passTex.values()) gl.deleteTexture(t);
      for (const f of frames.values()) {
        gl.deleteTexture(f.tex);
        gl.deleteFramebuffer(f.fbo);
      }
      still.clear();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
