/** Clips triangles against convex polygons, reusing its buffers between calls. */
export class PolygonClipper {
  /** The clipped polygon from the last {@link clip}, without the closing vertex. */
  readonly clipOutput: number[] = [];
  /** Fragments from the last {@link clipInverse}: each is its size followed by that many vertex coordinates. */
  readonly inverseVertices: number[] = [];
  private readonly scratch: number[] = [];

  /** Clips the input triangle against the convex, clockwise clipping area. If the triangle lies entirely within the
   * clipping area, false is returned. The clipping area must duplicate the first vertex at the end of the vertices
   * list. */
  clip(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, polygon: number[]) {
    const originalOutput = this.clipOutput;
    let clipped = false;

    // Avoid copy at the end.
    let input: number[], output: number[];
    if (polygon.length % 4 >= 2) {
      input = this.clipOutput;
      output = this.scratch;
    } else {
      input = this.scratch;
      output = this.clipOutput;
    }

    const v = polygon;
    input.length = 8;
    input[0] = x1;
    input[1] = y1;
    input[2] = x2;
    input[3] = y2;
    input[4] = x3;
    input[5] = y3;
    input[6] = x1;
    input[7] = y1;
    output.length = 0;

    const last = polygon.length - 4;
    for (let i = 0; ; i += 2) {
      const edgeX = v[i],
        edgeY = v[i + 1],
        ex = edgeX - v[i + 2],
        ey = edgeY - v[i + 3];
      const outputStart = output.length;
      const iv = input;
      x1 = iv[0];
      y1 = iv[1];
      let s1 = ey * (edgeX - x1) - ex * (edgeY - y1);
      for (let ii = 2, nn = input.length - 2; ii <= nn; ii += 2) {
        x2 = iv[ii];
        y2 = iv[ii + 1];
        const s2 = ey * (edgeX - x2) - ex * (edgeY - y2);
        if (s1 > 0) {
          if (s2 > 0) output.push(x2, y2); // v1 in, v2 in
          else {
            // v1 in, v2 out
            const ix = x2 - x1,
              iy = y2 - y1,
              t = s1 / (ix * ey - iy * ex);
            if (t >= 0 && t <= 1) {
              output.push(x1 + ix * t, y1 + iy * t);
              clipped = true;
            } else output.push(x2, y2);
          }
        } else if (s2 > 0) {
          // v1 out, v2 in
          const ix = x2 - x1,
            iy = y2 - y1,
            t = s1 / (ix * ey - iy * ex);
          if (t >= 0 && t <= 1) {
            output.push(x1 + ix * t, y1 + iy * t, x2, y2);
            clipped = true;
          } else output.push(x2, y2);
        } else clipped = true; // v1 out, v2 out
        x1 = x2;
        y1 = y2;
        s1 = s2;
      }

      if (outputStart === output.length) {
        // All outside.
        originalOutput.length = 0;
        return true;
      }

      output.push(output[0], output[1]);

      if (i === last) break;
      const temp = output;
      output = input;
      output.length = 0;
      input = temp;
    }

    if (originalOutput !== output) {
      const count = output.length - 2;
      originalOutput.length = count;
      for (let i = 0; i < count; i++) originalOutput[i] = output[i];
    } else originalOutput.length = originalOutput.length - 2;

    return clipped;
  }

  /** Computes the parts of the triangle outside the convex, clockwise clipping area into {@link inverseVertices}. */
  clipInverse(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, polygon: number[]) {
    const inverseVertices = this.inverseVertices;
    inverseVertices.length = 0;
    const vLast = polygon.length - 4;

    // Avoid copy at the end.
    let input: number[], output: number[];
    if (polygon.length % 4 >= 2) {
      input = this.clipOutput;
      output = this.scratch;
    } else {
      input = this.scratch;
      output = this.clipOutput;
    }

    const v = polygon;
    input.length = 8;
    input[0] = x1;
    input[1] = y1;
    input[2] = x2;
    input[3] = y2;
    input[4] = x3;
    input[5] = y3;
    input[6] = x1;
    input[7] = y1;
    output.length = 0;

    for (let i = 0; ; i += 2) {
      const edgeX = v[i],
        edgeY = v[i + 1],
        ex = edgeX - v[i + 2],
        ey = edgeY - v[i + 3];
      const outputStart = output.length,
        fragmentStart = inverseVertices.length;
      inverseVertices.push(0);
      const iv = input;
      x1 = iv[0];
      y1 = iv[1];
      let s1 = ey * (edgeX - x1) - ex * (edgeY - y1);
      for (let ii = 2, nn = input.length - 2; ii <= nn; ii += 2) {
        x2 = iv[ii];
        y2 = iv[ii + 1];
        const s2 = ey * (edgeX - x2) - ex * (edgeY - y2);
        if (s1 > 0) {
          if (s2 > 0) output.push(x2, y2); // v1 in, v2 in
          else {
            // v1 in, v2 out
            const ix = x2 - x1,
              iy = y2 - y1,
              t = s1 / (ix * ey - iy * ex);
            if (t >= 0 && t <= 1) {
              const cx = x1 + ix * t,
                cy = y1 + iy * t;
              output.push(cx, cy);
              inverseVertices.push(cx, cy, x2, y2);
            } else output.push(x2, y2);
          }
        } else if (s2 > 0) {
          // v1 out, v2 in
          const ix = x2 - x1,
            iy = y2 - y1,
            t = s1 / (ix * ey - iy * ex);
          if (t >= 0 && t <= 1) {
            const cx = x1 + ix * t,
              cy = y1 + iy * t;
            inverseVertices.push(cx, cy);
            output.push(cx, cy, x2, y2);
          } else output.push(x2, y2);
        } else inverseVertices.push(x2, y2); // v1 out, v2 out
        x1 = x2;
        y1 = y2;
        s1 = s2;
      }

      const fragmentSize = inverseVertices.length - fragmentStart - 1;
      if (fragmentSize >= 6) inverseVertices[fragmentStart] = fragmentSize;
      else inverseVertices.length = fragmentStart; // Degenerate.

      if (outputStart === output.length) break; // All outside.
      output.push(output[0], output[1]);
      if (i === vLast) break;
      const temp = output;
      output = input;
      output.length = 0;
      input = temp;
    }
  }

  /** Makes the polygon clockwise. Returns true if it is convex. */
  static makeClockwise(polygon: number[]) {
    const v = polygon;
    const n = polygon.length;

    let noCW = true,
      noCCW = true;
    let area = 0,
      prevX = v[n - 2],
      prevY = v[n - 1],
      currX = v[0],
      currY = v[1];
    for (let i = 2; i < n; i += 2) {
      const nextX = v[i],
        nextY = v[i + 1];
      area += currX * nextY - nextX * currY;
      const cross = (currX - prevX) * (nextY - currY) - (currY - prevY) * (nextX - currX);
      noCCW = noCCW && cross <= 0;
      noCW = noCW && cross >= 0;
      prevX = currX;
      prevY = currY;
      currX = nextX;
      currY = nextY;
    }
    area += currX * v[1] - v[0] * currY;
    const cross = (currX - prevX) * (v[1] - currY) - (currY - prevY) * (v[0] - currX);
    noCCW = noCCW && cross <= 0;
    noCW = noCW && cross >= 0;

    if (area >= 0) {
      for (let i = 0, lastX = n - 2, half = n >> 1; i < half; i += 2) {
        const x = v[i],
          y = v[i + 1];
        const other = lastX - i;
        v[i] = v[other];
        v[i + 1] = v[other + 1];
        v[other] = x;
        v[other + 1] = y;
      }
      return noCW;
    }
    return noCCW;
  }

  /** Replaces the polygon with its convex hull (monotone chain), clockwise. */
  makeConvex(polygon: number[]) {
    const n = polygon.length;
    const v = polygon;
    const sorted = this.clipOutput;
    sorted.length = n;

    sorted[0] = v[0];
    sorted[1] = v[1];
    for (let i = 2; i < n; i += 2) {
      const x = v[i],
        y = v[i + 1];
      let p = i - 2;
      for (; p >= 0 && (sorted[p] > x || (sorted[p] === x && sorted[p + 1] > y)); p -= 2) {
        sorted[p + 2] = sorted[p];
        sorted[p + 3] = sorted[p + 1];
      }
      sorted[p + 2] = x;
      sorted[p + 3] = y;
    }

    v[0] = sorted[0];
    v[1] = sorted[1];
    v[2] = sorted[2];
    v[3] = sorted[3];
    let s = 4;
    for (let i = 4; i < n; i += 2, s += 2) {
      const x = sorted[i],
        y = sorted[i + 1];
      while ((v[s - 2] - v[s - 4]) * (y - v[s - 3]) - (v[s - 1] - v[s - 3]) * (x - v[s - 4]) >= 0) {
        s -= 2;
        if (s === 2) break;
      }
      v[s] = x;
      v[s + 1] = y;
    }

    v[s] = sorted[n - 4];
    v[s + 1] = sorted[n - 3];
    const t = s;
    s += 2;
    for (let i = n - 6; i >= 0; i -= 2, s += 2) {
      const x = sorted[i],
        y = sorted[i + 1];
      while ((v[s - 2] - v[s - 4]) * (y - v[s - 3]) - (v[s - 1] - v[s - 3]) * (x - v[s - 4]) >= 0) {
        s -= 2;
        if (s === t) break;
      }
      v[s] = x;
      v[s + 1] = y;
    }
    polygon.length = s - 2;
  }
}
