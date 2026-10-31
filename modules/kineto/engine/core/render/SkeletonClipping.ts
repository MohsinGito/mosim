import type { ClippingAttachment } from '../attachments/ClippingAttachment';
import type { Color } from '../Color';
import type { Skeleton } from '../Skeleton';
import type { Slot } from '../Slot';
import { type NumberArrayLike, Utils } from '../Utils';
import { PolygonClipper } from './PolygonClipper';
import { Triangulator } from './Triangulator';

/** Clips attachment triangles against a {@link ClippingAttachment} polygon (or outside it, when inverse). */
export class SkeletonClipping {
  private triangulator: Triangulator | null = null;
  private clippingPolygon = new Array<number>();
  private clippingPolygons = new Array<Array<number>>();
  private readonly clipper = new PolygonClipper();
  clippedVertices = new Array<number>();
  clippedUVs = new Array<number>();
  clippedTriangles = new Array<number>();

  _clippedVerticesTyped = new Float32Array(1024);
  _clippedUVsTyped = new Float32Array(1024);
  _clippedTrianglesTyped = new Uint16Array(1024);
  clippedVerticesTyped = new Float32Array(0);
  clippedUVsTyped = new Float32Array(0);
  clippedTrianglesTyped = new Uint16Array(0);
  clippedVerticesLength = 0;
  clippedUVsLength = 0;
  clippedTrianglesLength = 0;

  private inverse = false;
  private clipAttachment: ClippingAttachment | null = null;

  get inverseVertices() {
    return this.clipper.inverseVertices;
  }

  clipStart(skeleton: Skeleton, slot: Slot, clip: ClippingAttachment) {
    if (this.clipAttachment) return;
    this.clipAttachment = clip;

    const n = clip.worldVerticesLength;
    this.inverse = clip.inverse;
    const clippingPolygon = Utils.setArraySize(this.clippingPolygon, n);
    clip.computeWorldVertices(skeleton, slot, 0, n, clippingPolygon, 0, 2);
    const convex = PolygonClipper.makeClockwise(clippingPolygon);
    if (convex || this.inverse || clip.convex) {
      if (!convex) this.clipper.makeConvex(clippingPolygon);
      clippingPolygon.push(clippingPolygon[0], clippingPolygon[1]);
      this.clippingPolygons.push(clippingPolygon);
    } else {
      if (this.triangulator === null) this.triangulator = new Triangulator();
      const triangulator = this.triangulator;
      const polygons = triangulator.decompose(clippingPolygon, triangulator.triangulate(clippingPolygon));
      for (let i = 0, nn = polygons.length; i < nn; i++) this.clippingPolygons.push(polygons[i]);
    }
  }

  /** Ends clipping if `slot` is the clipping attachment's end slot, or always when `slot` is omitted. */
  clipEnd(slot?: Slot) {
    if (!this.clipAttachment) return;
    if (slot && this.clipAttachment.endSlot !== slot.data) return;
    this.clipAttachment = null;
    this.clippingPolygons.length = 0;
  }

  isClipping() {
    return this.clipAttachment != null;
  }

  /** Clips positions only into {@link clippedVertices} and {@link clippedTriangles}. */
  clipTriangles(vertices: NumberArrayLike, triangles: NumberArrayLike, trianglesLength: number): boolean;
  /** Clips interleaved render vertices (x, y, light rgba, u, v, [dark rgba]) into {@link clippedVertices}. */
  clipTriangles(
    vertices: NumberArrayLike,
    triangles: NumberArrayLike,
    trianglesLength: number,
    uvs: NumberArrayLike,
    light: Color,
    dark: Color,
    twoColor: boolean,
    stride: number,
  ): boolean;
  clipTriangles(
    vertices: NumberArrayLike,
    triangles: NumberArrayLike,
    trianglesLength: number,
    uvs?: NumberArrayLike,
    light?: Color,
    dark?: Color,
    twoColor?: boolean,
    stride?: number,
  ): boolean {
    if (uvs && light && dark && typeof twoColor === 'boolean' && typeof stride === 'number')
      return this.clipTrianglesRender(vertices, triangles, trianglesLength, uvs, light, dark, twoColor, stride);
    return this.clipTrianglesNoRender(vertices, triangles, trianglesLength);
  }

  private clipTrianglesNoRender(vertices: NumberArrayLike, triangles: NumberArrayLike, trianglesLength: number) {
    const clipper = this.clipper;
    const clippedVertices = this.clippedVertices;
    clippedVertices.length = 0;
    const clippedTriangles = this.clippedTriangles;
    clippedTriangles.length = 0;
    let index = 0;

    if (this.inverse) {
      const polygon = this.clippingPolygons[0];
      const iv = clipper.inverseVertices;
      for (let i = 0; i < trianglesLength; i += 3) {
        let t = triangles[i] << 1;
        const x1 = vertices[t],
          y1 = vertices[t + 1];
        t = triangles[i + 1] << 1;
        const x2 = vertices[t],
          y2 = vertices[t + 1];
        t = triangles[i + 2] << 1;
        const x3 = vertices[t],
          y3 = vertices[t + 1];
        clipper.clipInverse(x1, y1, x2, y2, x3, y3, polygon);
        for (let offset = 0, nn = iv.length; offset < nn; ) {
          const polygonSize = iv[offset++];
          const vertexCount = polygonSize >> 1;
          let s = clippedVertices.length;
          Utils.setArraySize(clippedVertices, s + polygonSize);
          Utils.arrayCopy(iv, offset, clippedVertices, s, polygonSize);
          s = clippedTriangles.length;
          Utils.setArraySize(clippedTriangles, s + 3 * (vertexCount - 2));
          for (let ii = 1; ii < vertexCount - 1; ii++, s += 3) {
            clippedTriangles[s] = index;
            clippedTriangles[s + 1] = index + ii;
            clippedTriangles[s + 2] = index + ii + 1;
          }
          index += vertexCount;
          offset += polygonSize;
        }
      }
      return true;
    }

    const clipOutput = clipper.clipOutput;
    const polygons = this.clippingPolygons;
    const polygonsCount = polygons.length;
    let clipped = false;
    for (let i = 0; i < trianglesLength; i += 3) {
      let t = triangles[i] << 1;
      const x1 = vertices[t],
        y1 = vertices[t + 1];
      t = triangles[i + 1] << 1;
      const x2 = vertices[t],
        y2 = vertices[t + 1];
      t = triangles[i + 2] << 1;
      const x3 = vertices[t],
        y3 = vertices[t + 1];

      for (let p = 0; p < polygonsCount; p++) {
        let s = clippedVertices.length;
        if (clipper.clip(x1, y1, x2, y2, x3, y3, polygons[p])) {
          clipped = true;
          const clipOutputLength = clipOutput.length;
          if (clipOutputLength === 0) continue;
          const clipOutputCount = clipOutputLength >> 1;
          Utils.setArraySize(clippedVertices, s + clipOutputLength);
          Utils.arrayCopy(clipOutput, 0, clippedVertices, s, clipOutputLength);

          s = clippedTriangles.length;
          Utils.setArraySize(clippedTriangles, s + 3 * (clipOutputCount - 2));
          for (let ii = 1, nn = clipOutputCount - 1; ii < nn; ii++, s += 3) {
            clippedTriangles[s] = index;
            clippedTriangles[s + 1] = index + ii;
            clippedTriangles[s + 2] = index + ii + 1;
          }
          index += clipOutputCount;
        } else {
          Utils.setArraySize(clippedVertices, s + 3 * 2);
          clippedVertices[s] = x1;
          clippedVertices[s + 1] = y1;
          clippedVertices[s + 2] = x2;
          clippedVertices[s + 3] = y2;
          clippedVertices[s + 4] = x3;
          clippedVertices[s + 5] = y3;

          s = clippedTriangles.length;
          Utils.setArraySize(clippedTriangles, s + 3);
          clippedTriangles[s] = index;
          clippedTriangles[s + 1] = index + 1;
          clippedTriangles[s + 2] = index + 2;
          index += 3;
          break;
        }
      }
    }
    return clipped;
  }

  private clipTrianglesRender(
    vertices: NumberArrayLike,
    triangles: NumberArrayLike,
    trianglesLength: number,
    uvs: NumberArrayLike,
    light: Color,
    dark: Color,
    twoColor: boolean,
    stride: number,
  ) {
    const clipper = this.clipper;
    const clippedVertices = this.clippedVertices;
    clippedVertices.length = 0;
    const clippedTriangles = this.clippedTriangles;
    clippedTriangles.length = 0;
    let index = 0;

    if (this.inverse) {
      const polygon = this.clippingPolygons[0];
      const iv = clipper.inverseVertices;
      for (let i = 0; i < trianglesLength; i += 3) {
        const t0 = triangles[i],
          t1 = triangles[i + 1],
          t2 = triangles[i + 2];
        const x1 = vertices[t0 * stride],
          y1 = vertices[t0 * stride + 1];
        const x2 = vertices[t1 * stride],
          y2 = vertices[t1 * stride + 1];
        const x3 = vertices[t2 * stride],
          y3 = vertices[t2 * stride + 1];
        clipper.clipInverse(x1, y1, x2, y2, x3, y3, polygon);
        const nn = iv.length;
        if (nn === 0) continue;
        const u1 = uvs[t0 << 1],
          v1 = uvs[(t0 << 1) + 1];
        const u2 = uvs[t1 << 1],
          v2 = uvs[(t1 << 1) + 1];
        const u3 = uvs[t2 << 1],
          v3 = uvs[(t2 << 1) + 1];
        const d0 = y2 - y3,
          d1 = x3 - x2,
          d2 = x1 - x3,
          d4 = y3 - y1,
          d = 1 / (d0 * d2 + d1 * (y1 - y3));
        for (let offset = 0; offset < nn; ) {
          const polygonSize = iv[offset++];
          const vertexCount = polygonSize >> 1;
          let s = clippedVertices.length;
          Utils.setArraySize(clippedVertices, s + vertexCount * stride);
          for (let ii = 0; ii < polygonSize; ii += 2, s += stride) {
            const x = iv[offset + ii],
              y = iv[offset + ii + 1];
            const c0 = x - x3,
              c1 = y - y3,
              a = (d0 * c0 + d1 * c1) * d,
              b = (d4 * c0 + d2 * c1) * d,
              c = 1 - a - b;
            this.writeVertex(s, x, y, u1 * a + u2 * b + u3 * c, v1 * a + v2 * b + v3 * c, light, dark, twoColor);
          }
          s = clippedTriangles.length;
          Utils.setArraySize(clippedTriangles, s + 3 * (vertexCount - 2));
          for (let ii = 1; ii < vertexCount - 1; ii++, s += 3) {
            clippedTriangles[s] = index;
            clippedTriangles[s + 1] = index + ii;
            clippedTriangles[s + 2] = index + ii + 1;
          }
          index += vertexCount;
          offset += polygonSize;
        }
      }
      return true;
    }

    const clipOutput = clipper.clipOutput;
    const polygons = this.clippingPolygons;
    const polygonsCount = polygons.length;
    let clipped = false;
    for (let i = 0; i < trianglesLength; i += 3) {
      let t = triangles[i];
      const x1 = vertices[t * stride],
        y1 = vertices[t * stride + 1];
      const u1 = uvs[t << 1],
        v1 = uvs[(t << 1) + 1];
      t = triangles[i + 1];
      const x2 = vertices[t * stride],
        y2 = vertices[t * stride + 1];
      const u2 = uvs[t << 1],
        v2 = uvs[(t << 1) + 1];
      t = triangles[i + 2];
      const x3 = vertices[t * stride],
        y3 = vertices[t * stride + 1];
      const u3 = uvs[t << 1],
        v3 = uvs[(t << 1) + 1];

      let d0 = 0,
        d1 = 0,
        d2 = 0,
        d4 = 0,
        d = 0;
      for (let p = 0; p < polygonsCount; p++) {
        let s = clippedVertices.length;
        if (clipper.clip(x1, y1, x2, y2, x3, y3, polygons[p])) {
          clipped = true;
          const clipOutputLength = clipOutput.length;
          if (clipOutputLength === 0) continue;
          if (d === 0) {
            d0 = y2 - y3;
            d1 = x3 - x2;
            d2 = x1 - x3;
            d4 = y3 - y1;
            d = 1 / (d0 * d2 - d1 * d4);
          }

          let clipOutputCount = clipOutputLength >> 1;
          Utils.setArraySize(clippedVertices, s + clipOutputCount * stride);
          for (let ii = 0; ii < clipOutputLength; ii += 2, s += stride) {
            const x = clipOutput[ii],
              y = clipOutput[ii + 1];
            const c0 = x - x3,
              c1 = y - y3,
              a = (d0 * c0 + d1 * c1) * d,
              b = (d4 * c0 + d2 * c1) * d,
              c = 1 - a - b;
            this.writeVertex(s, x, y, u1 * a + u2 * b + u3 * c, v1 * a + v2 * b + v3 * c, light, dark, twoColor);
          }

          s = clippedTriangles.length;
          Utils.setArraySize(clippedTriangles, s + 3 * (clipOutputCount - 2));
          clipOutputCount--;
          for (let ii = 1; ii < clipOutputCount; ii++, s += 3) {
            clippedTriangles[s] = index;
            clippedTriangles[s + 1] = index + ii;
            clippedTriangles[s + 2] = index + ii + 1;
          }
          index += clipOutputCount + 1;
        } else {
          Utils.setArraySize(clippedVertices, s + 3 * stride);
          this.writeVertex(s, x1, y1, u1, v1, light, dark, twoColor);
          this.writeVertex(s + stride, x2, y2, u2, v2, light, dark, twoColor);
          this.writeVertex(s + stride * 2, x3, y3, u3, v3, light, dark, twoColor);

          s = clippedTriangles.length;
          Utils.setArraySize(clippedTriangles, s + 3);
          clippedTriangles[s] = index;
          clippedTriangles[s + 1] = index + 1;
          clippedTriangles[s + 2] = index + 2;
          index += 3;
          break;
        }
      }
    }
    return clipped;
  }

  private writeVertex(s: number, x: number, y: number, u: number, v: number, light: Color, dark: Color, twoColor: boolean) {
    const cv = this.clippedVertices;
    cv[s] = x;
    cv[s + 1] = y;
    cv[s + 2] = light.r;
    cv[s + 3] = light.g;
    cv[s + 4] = light.b;
    cv[s + 5] = light.a;
    cv[s + 6] = u;
    cv[s + 7] = v;
    if (twoColor) {
      cv[s + 8] = dark.r;
      cv[s + 9] = dark.g;
      cv[s + 10] = dark.b;
      cv[s + 11] = dark.a;
    }
  }

  /** Clips vertices with `stride` into the typed {@link clippedVerticesTyped}, with UVs unpacked into
   * {@link clippedUVsTyped}. */
  clipTrianglesUnpacked(
    vertices: NumberArrayLike,
    vertexStart: number,
    triangles: NumberArrayLike | Uint16Array,
    trianglesLength: number,
    uvs: NumberArrayLike,
    stride = 2,
  ) {
    const clipper = this.clipper;
    let index = 0;
    this.clippedVerticesLength = 0;
    this.clippedUVsLength = 0;
    this.clippedTrianglesLength = 0;

    if (this.inverse) {
      const polygon = this.clippingPolygons[0];
      const iv = clipper.inverseVertices;
      for (let i = 0; i < trianglesLength; i += 3) {
        const t0 = triangles[i],
          t1 = triangles[i + 1],
          t2 = triangles[i + 2];
        const x1 = vertices[vertexStart + t0 * stride],
          y1 = vertices[vertexStart + t0 * stride + 1];
        const x2 = vertices[vertexStart + t1 * stride],
          y2 = vertices[vertexStart + t1 * stride + 1];
        const x3 = vertices[vertexStart + t2 * stride],
          y3 = vertices[vertexStart + t2 * stride + 1];
        clipper.clipInverse(x1, y1, x2, y2, x3, y3, polygon);
        const nn = iv.length;
        if (nn === 0) continue;
        const u1 = uvs[t0 << 1],
          v1 = uvs[(t0 << 1) + 1];
        const u2 = uvs[t1 << 1],
          v2 = uvs[(t1 << 1) + 1];
        const u3 = uvs[t2 << 1],
          v3 = uvs[(t2 << 1) + 1];
        const d0 = y2 - y3,
          d1 = x3 - x2,
          d2 = x1 - x3,
          d4 = y3 - y1,
          d = 1 / (d0 * d2 + d1 * (y1 - y3));
        for (let offset = 0; offset < nn; ) {
          const polygonSize = iv[offset++];
          const vertexCount = polygonSize >> 1;
          let s = this.growVertices(vertexCount, stride);
          let uvIndex = this.clippedUVsLength - vertexCount * 2;
          const cv = this._clippedVerticesTyped,
            cu = this._clippedUVsTyped;
          for (let ii = 0; ii < polygonSize; ii += 2, s += stride, uvIndex += 2) {
            const x = iv[offset + ii],
              y = iv[offset + ii + 1];
            cv[s] = x;
            cv[s + 1] = y;
            const c0 = x - x3,
              c1 = y - y3,
              a = (d0 * c0 + d1 * c1) * d,
              b = (d4 * c0 + d2 * c1) * d,
              c = 1 - a - b;
            cu[uvIndex] = u1 * a + u2 * b + u3 * c;
            cu[uvIndex + 1] = v1 * a + v2 * b + v3 * c;
          }
          this.addFan(index, vertexCount);
          index += vertexCount;
          offset += polygonSize;
        }
      }
      this.finishTyped();
      return true;
    }

    const clipOutput = clipper.clipOutput;
    const polygons = this.clippingPolygons;
    const polygonsCount = polygons.length;
    let clipped = false;
    for (let i = 0; i < trianglesLength; i += 3) {
      let t = triangles[i];
      const x1 = vertices[vertexStart + t * stride],
        y1 = vertices[vertexStart + t * stride + 1];
      const u1 = uvs[t << 1],
        v1 = uvs[(t << 1) + 1];
      t = triangles[i + 1];
      const x2 = vertices[vertexStart + t * stride],
        y2 = vertices[vertexStart + t * stride + 1];
      const u2 = uvs[t << 1],
        v2 = uvs[(t << 1) + 1];
      t = triangles[i + 2];
      const x3 = vertices[vertexStart + t * stride],
        y3 = vertices[vertexStart + t * stride + 1];
      const u3 = uvs[t << 1],
        v3 = uvs[(t << 1) + 1];

      let d0 = 0,
        d1 = 0,
        d2 = 0,
        d4 = 0,
        d = 0;
      for (let p = 0; p < polygonsCount; p++) {
        if (clipper.clip(x1, y1, x2, y2, x3, y3, polygons[p])) {
          clipped = true;
          const clipOutputLength = clipOutput.length;
          if (clipOutputLength === 0) continue;
          if (d === 0) {
            d0 = y2 - y3;
            d1 = x3 - x2;
            d2 = x1 - x3;
            d4 = y3 - y1;
            d = 1 / (d0 * d2 - d1 * d4);
          }
          const clipOutputCount = clipOutputLength >> 1;
          let s = this.growVertices(clipOutputCount, stride);
          let uvIndex = this.clippedUVsLength - clipOutputCount * 2;
          const cv = this._clippedVerticesTyped,
            cu = this._clippedUVsTyped;
          for (let ii = 0; ii < clipOutputLength; ii += 2, s += stride, uvIndex += 2) {
            const x = clipOutput[ii],
              y = clipOutput[ii + 1];
            cv[s] = x;
            cv[s + 1] = y;
            const c0 = x - x3,
              c1 = y - y3,
              a = (d0 * c0 + d1 * c1) * d,
              b = (d4 * c0 + d2 * c1) * d,
              c = 1 - a - b;
            cu[uvIndex] = u1 * a + u2 * b + u3 * c;
            cu[uvIndex + 1] = v1 * a + v2 * b + v3 * c;
          }
          this.addFan(index, clipOutputCount);
          index += clipOutputCount;
        } else {
          const s = this.growVertices(3, stride);
          const uvIndex = this.clippedUVsLength - 6;
          const cv = this._clippedVerticesTyped,
            cu = this._clippedUVsTyped;
          cv[s] = x1;
          cv[s + 1] = y1;
          cv[s + stride] = x2;
          cv[s + stride + 1] = y2;
          cv[s + stride * 2] = x3;
          cv[s + stride * 2 + 1] = y3;
          cu[uvIndex] = u1;
          cu[uvIndex + 1] = v1;
          cu[uvIndex + 2] = u2;
          cu[uvIndex + 3] = v2;
          cu[uvIndex + 4] = u3;
          cu[uvIndex + 5] = v3;
          this.addFan(index, 3);
          index += 3;
          break;
        }
      }
    }
    this.finishTyped();
    return clipped;
  }

  /** Reserves `vertexCount` vertices and UVs in the typed buffers, returning the vertex write offset. */
  private growVertices(vertexCount: number, stride: number) {
    const s = this.clippedVerticesLength;
    const newLength = s + vertexCount * stride;
    if (this._clippedVerticesTyped.length < newLength) {
      const grown = new Float32Array(newLength * 2);
      grown.set(this._clippedVerticesTyped.subarray(0, s));
      this._clippedVerticesTyped = grown;
    }
    const uvLength = this.clippedUVsLength;
    const newUVLength = uvLength + vertexCount * 2;
    if (this._clippedUVsTyped.length < newUVLength) {
      const grown = new Float32Array(newUVLength * 2);
      grown.set(this._clippedUVsTyped.subarray(0, uvLength));
      this._clippedUVsTyped = grown;
    }
    this.clippedVerticesLength = newLength;
    this.clippedUVsLength = newUVLength;
    return s;
  }

  /** Appends a triangle fan over `vertexCount` vertices starting at `index`. */
  private addFan(index: number, vertexCount: number) {
    let s = this.clippedTrianglesLength;
    const newLength = s + 3 * (vertexCount - 2);
    if (this._clippedTrianglesTyped.length < newLength) {
      const grown = new Uint16Array(newLength * 2);
      grown.set(this._clippedTrianglesTyped.subarray(0, s));
      this._clippedTrianglesTyped = grown;
    }
    this.clippedTrianglesLength = newLength;
    const ct = this._clippedTrianglesTyped;
    for (let ii = 1; ii < vertexCount - 1; ii++, s += 3) {
      ct[s] = index;
      ct[s + 1] = index + ii;
      ct[s + 2] = index + ii + 1;
    }
  }

  private finishTyped() {
    this.clippedVerticesTyped = this._clippedVerticesTyped.subarray(0, this.clippedVerticesLength);
    this.clippedUVsTyped = this._clippedUVsTyped.subarray(0, this.clippedUVsLength);
    this.clippedTrianglesTyped = this._clippedTrianglesTyped.subarray(0, this.clippedTrianglesLength);
  }
}
