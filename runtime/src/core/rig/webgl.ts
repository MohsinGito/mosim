import type { DrawCommand } from "./draw";
import type { Blend, Rgba } from "./model";

/** World → screen: the world point (x, y) sits at the canvas centre, `zoom` pixels per unit. */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

export interface RenderOptions {
  /** Clear colour (premultiplied); omit to clear to transparent. */
  clear?: Rgba;
  /** Draw every piece as this flat colour (silhouette check). */
  silhouette?: Rgba | null;
  /** Keep what is already on the canvas (onion skins drawn first). */
  keep?: boolean;
}

const VS = `#version 300 es
in vec2 a_pos;
in vec2 a_uv;
in vec4 a_color;
in vec4 a_dark;
uniform vec4 u_view; // centre x, centre y, zoom, unused
uniform vec2 u_size;
out vec2 v_uv;
out vec4 v_color;
out vec4 v_dark;
void main() {
  vec2 p = (a_pos - u_view.xy) * u_view.z;
  gl_Position = vec4(p.x / (u_size.x * 0.5), p.y / (u_size.y * 0.5), 0.0, 1.0);
  v_uv = a_uv;
  v_color = a_color;
  v_dark = a_dark;
}`;

// highp: on phones mediump is 16-bit, too coarse for UVs on 2048-pixel atlas pages.
const FS = `#version 300 es
precision highp float;
in vec2 v_uv;
in vec4 v_color;
in vec4 v_dark; // rgb, and 1 when the piece has a dark tint
uniform sampler2D u_tex;
uniform vec4 u_flat;
uniform float u_useFlat;
out vec4 outColor;
void main() {
  vec4 t = texture(u_tex, v_uv);
  vec4 c = t * vec4(v_color.rgb * v_color.a, v_color.a);
  // Two-colour tint: the premultiplied texel's missing brightness takes the dark colour.
  c.rgb += (t.a - t.rgb) * v_dark.rgb * v_color.a * v_dark.a;
  outColor = mix(c, u_flat * t.a * v_color.a, u_useFlat);
}`;

const FLOATS = 12;
const MAX_VERTS = 65536;

interface Tex {
  tex: WebGLTexture;
  pma: boolean;
}

/** Draws rig draw lists with WebGL2 (editor stage, previews, reference demo). */
export class RigRenderer {
  readonly gl: WebGL2RenderingContext;
  private program: WebGLProgram;
  private vbo: WebGLBuffer;
  private ibo: WebGLBuffer;
  private vao: WebGLVertexArrayObject;
  private verts = new Float32Array(MAX_VERTS * FLOATS);
  private index = new Uint32Array(MAX_VERTS * 3);
  private vCount = 0;
  private iCount = 0;
  private textures = new Map<string, Tex>();
  private white: WebGLTexture;
  private current: { page: string; blend: Blend } | null = null;
  private loc: {
    view: WebGLUniformLocation | null;
    size: WebGLUniformLocation | null;
    flat: WebGLUniformLocation | null;
    useFlat: WebGLUniformLocation | null;
  };

  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      stencil: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.program = link(gl, VS, FS);
    const vbo = gl.createBuffer();
    const ibo = gl.createBuffer();
    const vao = gl.createVertexArray();
    if (!vbo || !ibo || !vao) throw new Error("WebGL buffers failed");
    this.vbo = vbo;
    this.ibo = ibo;
    this.vao = vao;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.verts.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.index.byteLength, gl.DYNAMIC_DRAW);
    const attr = (name: string, size: number, offset: number) => {
      const l = gl.getAttribLocation(this.program, name);
      gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, size, gl.FLOAT, false, FLOATS * 4, offset * 4);
    };
    attr("a_pos", 2, 0);
    attr("a_uv", 2, 2);
    attr("a_color", 4, 4);
    attr("a_dark", 4, 8);
    gl.bindVertexArray(null);
    this.loc = {
      view: gl.getUniformLocation(this.program, "u_view"),
      size: gl.getUniformLocation(this.program, "u_size"),
      flat: gl.getUniformLocation(this.program, "u_flat"),
      useFlat: gl.getUniformLocation(this.program, "u_useFlat"),
    };
    const white = gl.createTexture();
    if (!white) throw new Error("WebGL texture failed");
    this.white = white;
    gl.bindTexture(gl.TEXTURE_2D, white);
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
  }

  hasTexture(page: string): boolean {
    return this.textures.has(page);
  }

  /** Uploads a page. Straight-alpha images are premultiplied on upload. */
  setTexture(page: string, image: TexImageSource, pma = false): void {
    const gl = this.gl;
    const old = this.textures.get(page);
    const tex = old?.tex ?? gl.createTexture();
    if (!tex) return;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !pma);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.textures.set(page, { tex, pma: true });
  }

  deleteTexture(page: string): void {
    const t = this.textures.get(page);
    if (t) this.gl.deleteTexture(t.tex);
    this.textures.delete(page);
  }

  /** Resizes the drawing buffer to the canvas' CSS size × devicePixelRatio. */
  /**
   * Sizes the drawing buffer to the canvas on screen. Pass the CSS size when the caller already
   * knows it (a ResizeObserver): reading `clientWidth` every frame forces a page layout.
   */
  fit(cssWidth?: number, cssHeight?: number): { width: number; height: number } {
    const dpr = globalThis.devicePixelRatio || 1;
    const w = Math.max(1, Math.round((cssWidth ?? this.canvas.clientWidth) * dpr));
    const h = Math.max(1, Math.round((cssHeight ?? this.canvas.clientHeight) * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    return { width: w, height: h };
  }

  render(list: DrawCommand[], view: View, options: RenderOptions = {}): void {
    const gl = this.gl;
    const { width, height } = { width: this.canvas.width, height: this.canvas.height };
    gl.viewport(0, 0, width, height);
    if (!options.keep) {
      const c = options.clear ?? [0, 0, 0, 0];
      gl.clearColor(c[0], c[1], c[2], c[3]);
      gl.clearStencil(0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    }
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.uniform4f(this.loc.view, view.x, view.y, view.zoom, 0);
    gl.uniform2f(this.loc.size, width, height);
    const flat = options.silhouette;
    gl.uniform4f(this.loc.flat, flat?.[0] ?? 0, flat?.[1] ?? 0, flat?.[2] ?? 0, flat?.[3] ?? 1);
    gl.uniform1f(this.loc.useFlat, flat ? 1 : 0);
    gl.enable(gl.BLEND);
    gl.disable(gl.STENCIL_TEST);
    this.current = null;
    for (const cmd of list) {
      if (cmd.kind === "clip") {
        this.flush();
        this.clip(cmd.polygon);
        continue;
      }
      if (cmd.kind === "unclip") {
        this.flush();
        gl.disable(gl.STENCIL_TEST);
        continue;
      }
      if (!this.textures.has(cmd.page)) continue;
      const vertices = cmd.positions.length / 2;
      if (
        !this.current ||
        this.current.page !== cmd.page ||
        this.current.blend !== cmd.blend ||
        this.vCount + vertices > MAX_VERTS ||
        this.iCount + cmd.triangles.length > this.index.length
      ) {
        this.flush();
        this.current = { page: cmd.page, blend: cmd.blend };
      }
      const base = this.vCount;
      const [r, g, b, a] = cmd.color;
      const dark = cmd.dark;
      for (let i = 0; i < vertices; i++) {
        const o = (base + i) * FLOATS;
        this.verts[o] = cmd.positions[i * 2] ?? 0;
        this.verts[o + 1] = cmd.positions[i * 2 + 1] ?? 0;
        this.verts[o + 2] = cmd.uvs[i * 2] ?? 0;
        this.verts[o + 3] = cmd.uvs[i * 2 + 1] ?? 0;
        this.verts[o + 4] = r;
        this.verts[o + 5] = g;
        this.verts[o + 6] = b;
        this.verts[o + 7] = a;
        this.verts[o + 8] = dark?.[0] ?? 0;
        this.verts[o + 9] = dark?.[1] ?? 0;
        this.verts[o + 10] = dark?.[2] ?? 0;
        this.verts[o + 11] = dark ? 1 : 0;
      }
      for (let i = 0; i < cmd.triangles.length; i++) {
        this.index[this.iCount + i] = base + (cmd.triangles[i] ?? 0);
      }
      this.vCount += vertices;
      this.iCount += cmd.triangles.length;
    }
    this.flush();
    gl.disable(gl.STENCIL_TEST);
    gl.bindVertexArray(null);
  }

  private flush(): void {
    if (!this.current || this.iCount === 0) {
      this.vCount = 0;
      this.iCount = 0;
      return;
    }
    const gl = this.gl;
    const tex = this.textures.get(this.current.page);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex?.tex ?? this.white);
    switch (this.current.blend) {
      case "additive":
        gl.blendFunc(gl.ONE, gl.ONE);
        break;
      case "multiply":
        gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
        break;
      case "screen":
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
        break;
      default:
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.verts, 0, this.vCount * FLOATS);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, this.index, 0, this.iCount);
    gl.drawElements(gl.TRIANGLES, this.iCount, gl.UNSIGNED_INT, 0);
    this.vCount = 0;
    this.iCount = 0;
  }

  /** Writes the polygon into the stencil (even-odd, so concave shapes work), then tests on it. */
  private clip(polygon: Float32Array): void {
    const gl = this.gl;
    const n = polygon.length / 2;
    if (n < 3) return;
    gl.enable(gl.STENCIL_TEST);
    gl.clearStencil(0);
    gl.clear(gl.STENCIL_BUFFER_BIT);
    gl.colorMask(false, false, false, false);
    gl.stencilFunc(gl.ALWAYS, 0, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INVERT);
    for (let i = 0; i < n; i++) {
      const o = i * FLOATS;
      this.verts[o] = polygon[i * 2] ?? 0;
      this.verts[o + 1] = polygon[i * 2 + 1] ?? 0;
    }
    let k = 0;
    for (let i = 1; i + 1 < n; i++) {
      this.index[k++] = 0;
      this.index[k++] = i;
      this.index[k++] = i + 1;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.verts, 0, n * FLOATS);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, this.index, 0, k);
    gl.bindTexture(gl.TEXTURE_2D, this.white);
    gl.drawElements(gl.TRIANGLES, k, gl.UNSIGNED_INT, 0);
    gl.colorMask(true, true, true, true);
    gl.stencilFunc(gl.EQUAL, 0xff, 0xff);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
  }

  dispose(): void {
    const gl = this.gl;
    for (const t of this.textures.values()) gl.deleteTexture(t.tex);
    this.textures.clear();
    gl.deleteTexture(this.white);
    gl.deleteBuffer(this.vbo);
    gl.deleteBuffer(this.ibo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
  }
}

function link(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const compile = (type: number, src: string) => {
    const s = gl.createShader(type);
    if (!s) throw new Error("WebGL shader failed");
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(s) ?? "shader compile failed");
    }
    return s;
  };
  const p = gl.createProgram();
  if (!p) throw new Error("WebGL program failed");
  gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(p) ?? "program link failed");
  }
  return p;
}
