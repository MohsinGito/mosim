import { AnimationState } from './core/animation/AnimationState';
import { AnimationStateData } from './core/animation/AnimationStateData';
import type { TrackEntry } from './core/animation/TrackEntry';
import { Physics } from './core/Physics';
import { Skeleton } from './core/Skeleton';
import type { SkeletonData } from './core/SkeletonData';
import { TextureAtlas, type TextureAtlasPage } from './core/TextureAtlas';
import { drawCanvas } from './render/canvas';
import type { Camera } from './render/webgl';
import { loadSkeletonData } from './runtime';

export interface Character { name: string; data: SkeletonData; atlas: TextureAtlas; pages: Map<TextureAtlasPage, HTMLImageElement> }

/** Loads `<url><file>` (`.json` or `.skel`), `<url><name>.atlas` and its page images. `url` ends with `/`. */
export async function loadCharacter(url: string, name: string, file = `${name}.json`): Promise<Character> {
  const get = async (f: string) => {
    const r = await fetch(url + f);
    if (!r.ok) throw new Error(`Kineto: ${url + f} ${r.status}`);
    return r;
  };
  const skeleton = get(file).then((r) => (file.endsWith('.skel') ? r.arrayBuffer() : r.json()));
  const [json, text] = await Promise.all([skeleton, get(`${name}.atlas`).then((r) => r.text())]);
  const atlas = new TextureAtlas(text);
  const pages = new Map(await Promise.all(atlas.pages.map(async (p) => [p, await image(url + p.name)] as const)));
  return { name, data: loadSkeletonData(json, atlas), atlas, pages };
}

function image(src: string): Promise<HTMLImageElement> {
  return new Promise((ok, fail) => {
    const img = new Image();
    img.onload = () => ok(img);
    img.onerror = () => fail(new Error(`Kineto: can't load ${src}`));
    img.src = src;
  });
}

/** One character on a 2D canvas. Its feet (the rig origin) sit at x, y in canvas pixels. Skip update() while offscreen. */
export class Actor<A extends string = string> {
  readonly skeleton: Skeleton;
  readonly state: AnimationState;
  x = 0;
  y = 0;
  scale = 1;
  /** Face left. Rigs face right. */
  flip = false;
  timeScale = 1;
  private readonly camera: Camera = { x: 0, y: 0, zoom: 1 };

  constructor(readonly character: Character) {
    this.skeleton = new Skeleton(character.data);
    this.state = new AnimationState(new AnimationStateData(character.data));
    this.skeleton.setupPose();
    this.skeleton.updateWorldTransform(Physics.reset);
  }

  play(name: A, loop = true, track = 0): TrackEntry { return this.state.setAnimation(track, name, loop); }
  queue(name: A, loop = true, delay = 0, track = 0): TrackEntry { return this.state.addAnimation(track, name, loop, delay); }
  mix(from: A, to: A, seconds: number) { this.state.data.setMix(from, to, seconds); }

  update(dt: number) {
    const t = dt * this.timeScale;
    this.skeleton.scaleX = this.flip ? -1 : 1;
    this.state.update(t);
    this.state.apply(this.skeleton);
    this.skeleton.update(t);
    this.skeleton.updateWorldTransform(Physics.update);
  }

  /** Draws in canvas pixels, ignoring the context's transform (and restoring it after). */
  draw(ctx: CanvasRenderingContext2D) {
    const { width, height } = ctx.canvas;
    const cam = this.camera;
    cam.x = (width / 2 - this.x) / this.scale;
    cam.y = (this.y - height / 2) / this.scale;
    cam.zoom = this.scale;
    ctx.save();
    drawCanvas(ctx, this.skeleton, this.character.pages, cam);
    ctx.restore();
  }
}
