import type { Skeleton } from '../core/Skeleton';
import { type RenderCommand, SkeletonRendererCore } from '../core/SkeletonRendererCore';
import { BlendMode } from '../core/SlotData';
import { TextureFilter } from '../core/Texture';
import type { TextureAtlasPage } from '../core/TextureAtlas';
import { compileProgram } from './shader';

/** World point at the canvas centre, pixels per world unit. World y is up. */
export interface Camera { x: number; y: number; zoom: number }

/** What a page's `texture` holds once a WebGLRenderer has it. */
/** `flipY`: the image was uploaded upside down (Phaser 4 does). */
export interface GLPageTexture { texture: WebGLTexture; pma: boolean; flipY: boolean; owner: WebGLRenderer | null }

const WORDS = 6;
const START_VERTS = 4096;
/** Uint16 indices address at most this many vertices per draw. */
const MAX_VERTS = 65536;

/** Batched skeleton renderer on SkeletonRendererCore: two-colour tint, PMA, blend modes, clipping, sequences. */
export class WebGLRenderer {
  private readonly core = new SkeletonRendererCore();
  private readonly program: WebGLProgram;
  private readonly uniforms: Record<'m' | 'o' | 'fill' | 'pma' | 'flipY', WebGLUniformLocation>;
  private readonly vbo: WebGLBuffer;
  private readonly ibo: WebGLBuffer;
  private floats = new Float32Array(START_VERTS * WORDS);
  private words = new Uint32Array(this.floats.buffer);
  private indices = new Uint16Array(START_VERTS * 3);
  private readonly maxAttribs: number;
  private readonly resetDivisor: (index: number) => void;
  private readonly owned = new Set<GLPageTexture>();
  private nv = 0;
  private ni = 0;
  private texture: GLPageTexture | null = null;
  private blend = -1;

  constructor(readonly gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.program = compileProgram(gl);
    const u = (n: string) => gl.getUniformLocation(this.program, n)!;
    this.uniforms = { m: u('m'), o: u('o'), fill: u('fill'), pma: u('pma'), flipY: u('flipY') };
    this.vbo = gl.createBuffer()!;
    this.ibo = gl.createBuffer()!;
    this.allocateGpu();
    this.maxAttribs = gl.getParameter(gl.MAX_VERTEX_ATTRIBS) as number;
    const gl2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? gl : null;
    const ext = gl2 ? null : gl.getExtension('ANGLE_instanced_arrays');
    this.resetDivisor = (i) => (gl2 ? gl2.vertexAttribDivisor(i, 0) : ext?.vertexAttribDivisorANGLE(i, 0));
  }

  /** Uploads a page image and sets `page.texture`. `pma`: the image is already premultiplied. */
  setPage(page: TextureAtlasPage, image: TexImageSource, pma = page.pma) {
    const gl = this.gl;
    const old = page.texture as GLPageTexture | null;
    const tex = old?.owner === this ? old.texture : gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !pma);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    const w = 'width' in image ? Number(image.width) : 0, h = 'height' in image ? Number(image.height) : 0;
    const mips = page.minFilter !== TextureFilter.Nearest && page.minFilter !== TextureFilter.Linear;
    // WebGL1 can't mipmap non-power-of-two images.
    const canMip = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext || (pot(w) && pot(h));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mips && !canMip ? gl.LINEAR : page.minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, page.magFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, page.uWrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, page.vWrap);
    if (mips && canMip) gl.generateMipmap(gl.TEXTURE_2D);
    const entry: GLPageTexture = { texture: tex, pma: true, flipY: false, owner: this };
    if (old?.owner === this) this.owned.delete(old);
    this.owned.add(entry);
    page.setTexture(entry);
  }

  /** A page whose GL texture someone else owns (Phaser): never uploaded or freed here. */
  usePage(page: TextureAtlasPage, texture: WebGLTexture, pma: boolean, flipY = false) {
    const cur = page.texture as GLPageTexture | null;
    if (cur && cur.texture === texture && cur.pma === pma && cur.flipY === flipY) return;
    page.setTexture({ texture, pma, flipY, owner: null } satisfies GLPageTexture);
  }

  /** Sets the viewport and camera framing. Doesn't clear. */
  begin(camera: Camera, width: number, height: number) {
    const z = camera.zoom;
    this.beginTransform(z, 0, 0, -z, width / 2 - camera.x * z, height / 2 + camera.y * z, width, height);
  }

  /** Any 2D affine: screen px (y down) = [a c e; b d f] * world. */
  beginTransform(a: number, b: number, c: number, d: number, e: number, f: number, width: number, height: number) {
    const gl = this.gl;
    gl.viewport(0, 0, width, height);
    // A host engine (Phaser) may leave its own attributes and tests on.
    for (let i = 4; i < this.maxAttribs; i++) gl.disableVertexAttribArray(i);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.enable(gl.BLEND);
    gl.useProgram(this.program);
    const sx = 2 / width, sy = -2 / height;
    gl.uniform4f(this.uniforms.m, a * sx, b * sy, c * sx, d * sy);
    gl.uniform2f(this.uniforms.o, e * sx - 1, f * sy + 1);
    gl.uniform4f(this.uniforms.fill, 0, 0, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    const stride = WORDS * 4;
    // Phaser 4 draws instanced: its divisors may still be set on these attributes.
    for (let i = 0; i < 4; i++) this.resetDivisor(i);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 8);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.UNSIGNED_BYTE, true, stride, 16);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 4, gl.UNSIGNED_BYTE, true, stride, 20);
    gl.activeTexture(gl.TEXTURE0);
    this.texture = null;
    this.blend = -1;
  }

  /** Draws as a flat silhouette of one colour (0-1 rgba), for outlines. Null draws normally. */
  setFill(rgba: readonly [number, number, number, number] | null) {
    this.flush();
    if (rgba) this.gl.uniform4f(this.uniforms.fill, rgba[0], rgba[1], rgba[2], rgba[3]);
    else this.gl.uniform4f(this.uniforms.fill, 0, 0, 0, 0);
  }

  draw(skeleton: Skeleton, opts?: { tint?: [number, number, number, number] }) {
    this.drawCommands(this.commands(skeleton, opts?.tint));
  }

  /** The skeleton's batched draw commands (PMA), valid until the next call. Draw them more than once with drawCommands. */
  commands(skeleton: Skeleton, tint?: [number, number, number, number]): RenderCommand | undefined {
    return this.core.render(skeleton, true, tint);
  }

  drawCommands(first: RenderCommand | undefined) {
    for (let cmd = first; cmd; cmd = cmd.next) {
      const tex = cmd.texture as GLPageTexture | null;
      if (!tex) continue;
      if (tex !== this.texture || cmd.blendMode !== this.blend || this.nv + cmd.numVertices > MAX_VERTS
        || this.nv + cmd.numVertices > this.floats.length / WORDS || this.ni + cmd.numIndices > this.indices.length) {
        this.flush();
        this.reserve(cmd.numVertices, cmd.numIndices);
        if (tex !== this.texture) this.bindTexture(tex);
        if (cmd.blendMode !== this.blend) this.setBlend(cmd.blendMode);
      }
      const base = this.nv, P = cmd.positions, U = cmd.uvs, C = cmd.colors, D = cmd.darkColors;
      for (let i = 0, o = base * WORDS; i < cmd.numVertices; i++, o += WORDS) {
        this.floats[o] = P[i * 2]; this.floats[o + 1] = P[i * 2 + 1];
        this.floats[o + 2] = U[i * 2]; this.floats[o + 3] = U[i * 2 + 1];
        this.words[o + 4] = C[i]; this.words[o + 5] = D[i];
      }
      const I = cmd.indices;
      for (let i = 0; i < cmd.numIndices; i++) this.indices[this.ni + i] = I[i] + base;
      this.nv += cmd.numVertices;
      this.ni += cmd.numIndices;
    }
  }

  end() {
    this.flush();
    const gl = this.gl;
    for (let i = 0; i < 4; i++) gl.disableVertexAttribArray(i);
  }

  dispose() {
    const gl = this.gl;
    for (const t of this.owned) gl.deleteTexture(t.texture);
    this.owned.clear();
    gl.deleteBuffer(this.vbo);
    gl.deleteBuffer(this.ibo);
    gl.deleteProgram(this.program);
  }

  /** Grows the CPU and GPU buffers (only ever up) so one batch of this size fits. Call with nothing pending. */
  private reserve(verts: number, indices: number) {
    let v = this.floats.length / WORDS, i = this.indices.length;
    if (verts <= v && indices <= i) return;
    while (v < verts) v *= 2;
    while (i < indices) i *= 2;
    this.floats = new Float32Array(Math.min(v, MAX_VERTS) * WORDS);
    this.words = new Uint32Array(this.floats.buffer);
    this.indices = new Uint16Array(i);
    this.allocateGpu();
  }

  private allocateGpu() {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.floats.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.indices.byteLength, gl.DYNAMIC_DRAW);
  }

  private bindTexture(tex: GLPageTexture) {
    this.texture = tex;
    this.gl.bindTexture(this.gl.TEXTURE_2D, tex.texture);
    this.gl.uniform1f(this.uniforms.pma, tex.pma ? 1 : 0);
    this.gl.uniform1f(this.uniforms.flipY, tex.flipY ? 1 : 0);
  }

  private setBlend(mode: BlendMode) {
    const gl = this.gl;
    this.blend = mode;
    if (mode === BlendMode.Additive) gl.blendFunc(gl.ONE, gl.ONE);
    else if (mode === BlendMode.Multiply) gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
    else if (mode === BlendMode.Screen) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  private flush() {
    if (!this.ni) return;
    const gl = this.gl;
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.floats.subarray(0, this.nv * WORDS));
    gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, this.indices.subarray(0, this.ni));
    gl.drawElements(gl.TRIANGLES, this.ni, gl.UNSIGNED_SHORT, 0);
    this.nv = 0;
    this.ni = 0;
  }
}

const pot = (n: number) => n > 0 && (n & (n - 1)) === 0;
