export class View2D {
  x = 0; y = 0; zoom = 1;
  width = 1; height = 1;

  toScreen(wx: number, wy: number): [number, number] {
    return [(wx - this.x) * this.zoom + this.width / 2, this.height / 2 - (wy - this.y) * this.zoom];
  }

  toWorld(sx: number, sy: number): [number, number] {
    return [(sx - this.width / 2) / this.zoom + this.x, (this.height / 2 - sy) / this.zoom + this.y];
  }

  zoomAt(sx: number, sy: number, factor: number) {
    const [wx, wy] = this.toWorld(sx, sy);
    this.zoom = Math.min(50, Math.max(0.02, this.zoom * factor));
    const [nx, ny] = this.toWorld(sx, sy);
    this.x += wx - nx;
    this.y += wy - ny;
  }

  fit(minX: number, minY: number, maxX: number, maxY: number, pad = 0.12) {
    // Not laid out yet: a zero zoom would turn every later pan and zoom into Infinity.
    if (this.width <= 1 || this.height <= 1) return;
    const w = Math.max(maxX - minX, 1), h = Math.max(maxY - minY, 1);
    this.zoom = Math.min(50, Math.max(0.02, Math.min(this.width / (w * (1 + pad * 2)), this.height / (h * (1 + pad * 2)))));
    this.x = (minX + maxX) / 2;
    this.y = (minY + maxY) / 2;
  }
}
