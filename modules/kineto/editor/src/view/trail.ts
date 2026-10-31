import type { App } from '../model/app';
import { tip } from './verts';

/** Selected bone's tip path over the current animation, recomputed only when inputs change. */
export class Trail {
  private key = '';
  private pts = new Float32Array(0);
  private version = 0;

  constructor(private readonly app: App) {
    app.on(['structure', 'keys', 'selection'], () => this.version++);
  }

  points(): Float32Array | null {
    const app = this.app, p = app.player, bone = app.selectedBone();
    if (!bone) return null;
    const key = `${this.version}|${p.anim}|${bone.data.name}|${p.fps}`;
    if (key === this.key) return this.pts;
    const n = Math.max(1, Math.round(p.duration * p.fps)) + 1;
    if (this.pts.length !== n * 2) this.pts = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      p.poseAt(i / p.fps);
      const [x, y] = tip(bone);
      this.pts[i * 2] = x;
      this.pts[i * 2 + 1] = y;
    }
    this.key = key;
    return this.pts;
  }
}
