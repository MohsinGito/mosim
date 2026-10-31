import { WebGLRenderer } from '../../../engine/render/webgl';
import { skeletonBounds } from '../../../engine/render/geometry';
import { hiDpi } from '../core/dom';
import type { App } from '../model/app';
import { View2D } from './camera';
import { ViewInput } from './input';
import { drawBones } from './overlay-bones';
import { drawConstraints, drawPhysics } from './overlay-gizmos';
import { drawGrid, drawTrail } from './overlay-grid';
import { drawShapes } from './overlay-shapes';
import { Trail } from './trail';
import { WorldDraw } from './world-draw';

type RGBA = [number, number, number, number];
const ONION_BEFORE: RGBA = [1, 0.4, 0.4, 0.3];
const ONION_AFTER: RGBA = [0.4, 1, 0.55, 0.3];
const ONION_COUNT = 3, ONION_STEP_FRAMES = 2;
const bounds = new Float32Array(4);

/** WebGL skeleton plus a 2D overlay canvas for debug drawing, bones and gizmos. */
export class Viewport {
  readonly view = new View2D();
  readonly input: ViewInput;
  readonly world: WorldDraw;
  /** Extra drawing in world units (examples). */
  drawExtra: ((d: WorldDraw) => void) | null = null;
  private readonly renderer: WebGLRenderer;
  private readonly octx: CanvasRenderingContext2D;
  private readonly trail: Trail;
  private dpr = 1;

  constructor(private readonly app: App, private readonly gl: HTMLCanvasElement, private readonly overlay: HTMLCanvasElement) {
    const ctx = gl.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: true })
      ?? gl.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: true });
    if (!ctx) throw new Error('WebGL unavailable');
    this.renderer = new WebGLRenderer(ctx);
    const { atlas, assets } = app.session;
    for (const page of atlas.pages) {
      const img = assets.images.get(page.name);
      if (img) this.renderer.setPage(page, img);
    }
    this.octx = overlay.getContext('2d')!;
    this.input = new ViewInput(app, this.view, overlay);
    this.world = new WorldDraw(this.octx, this.view);
    this.trail = new Trail(app);
  }

  resize() {
    this.dpr = hiDpi(this.gl);
    hiDpi(this.overlay);
    this.view.width = this.gl.clientWidth;
    this.view.height = this.gl.clientHeight;
  }

  /** Frames the current pose, or with `setup` the setup-pose bounds stored in the file. */
  fit(setup = false) {
    this.resize();
    const sk = this.app.skeleton, d = this.app.data;
    if (setup && d.width > 0 && d.height > 0) {
      this.view.fit(sk.x + d.x, sk.y + d.y, sk.x + d.x + d.width, sk.y + d.y + d.height);
      return;
    }
    skeletonBounds(sk, bounds);
    if (!Number.isFinite(bounds[0])) { bounds[0] = d.x; bounds[1] = d.y; bounds[2] = d.x + (d.width || 400); bounds[3] = d.y + (d.height || 400); }
    this.view.fit(bounds[0], bounds[1], bounds[2], bounds[3]);
  }

  /** Poses (via the player) and draws one frame. */
  frame(dt: number) {
    this.resize();
    const app = this.app, p = app.player, f = app.debug, v = this.view;
    const timeline = p.mode === 'animate' && !p.preview && p.animation() !== null;
    const trail = timeline && f.trails ? this.trail.points() : null;
    const cam = { x: v.x, y: v.y, zoom: v.zoom * this.dpr };
    const gl = this.renderer.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.renderer.begin(cam, this.gl.width, this.gl.height);
    if (timeline && f.onion) this.onion();
    p.pose(dt);
    this.renderer.draw(app.skeleton);
    this.renderer.end();
    this.drawOverlay(trail);
  }

  private onion() {
    const p = this.app.player, d = p.duration, step = ONION_STEP_FRAMES / p.fps;
    for (let k = ONION_COUNT; k >= 1; k--) {
      const fade = 1 - (k - 1) / ONION_COUNT;
      for (const [sign, col] of [[-1, ONION_BEFORE], [1, ONION_AFTER]] as const) {
        let t = p.time + sign * k * step;
        if (d > 0) t = p.loop ? ((t % d) + d) % d : Math.min(Math.max(t, 0), d);
        p.poseAt(t);
        this.renderer.draw(this.app.skeleton, { tint: [col[0], col[1], col[2], col[3] * fade] });
      }
    }
  }

  private drawOverlay(trail: Float32Array | null) {
    const ctx = this.octx, v = this.view, app = this.app, f = app.debug, sk = app.skeleton;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, v.width, v.height);
    if (f.grid) drawGrid(ctx, v);
    const slotName = app.selectedSlotName();
    drawShapes(ctx, v, sk, f, slotName ? sk.findSlot(slotName) : null);
    const cname = app.sel?.kind === 'constraint' ? app.sel.name : null;
    if (f.physics) drawPhysics(ctx, v, sk, cname);
    if (f.constraints) drawConstraints(ctx, v, sk, cname);
    if (trail) drawTrail(ctx, v, trail, Math.round(app.player.time * app.player.fps));
    if (f.bones) drawBones(ctx, v, sk, app.selectedBone(), f.names);
    this.drawExtra?.(this.world);
  }
}
