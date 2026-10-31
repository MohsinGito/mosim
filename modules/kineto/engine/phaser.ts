import { AnimationState } from './core/animation/AnimationState';
import { AnimationStateData } from './core/animation/AnimationStateData';
import { Physics } from './core/Physics';
import { Skeleton } from './core/Skeleton';
import type { SkeletonData } from './core/SkeletonData';
import { TextureAtlas } from './core/TextureAtlas';
import { WebGLRenderer } from './render/webgl';
import { loadSkeletonData } from './runtime';

type PhaserNS = any;
const OUTLINE_DIRS = 8;
const renderers = new WeakMap<WebGLRenderingContext, WebGLRenderer>();

function rendererFor(gl: WebGLRenderingContext) {
  let r = renderers.get(gl);
  if (!r) renderers.set(gl, (r = new WebGLRenderer(gl)));
  return r;
}

/**
 * Phaser 4 (and 3.60+) WebGL bridge. Call once with the Phaser namespace:
 *
 *   const kineto = registerKineto(Phaser);
 *   preload: kineto.preload(this, 'hero', 'assets/hero/');
 *   create:  const hero = kineto.add(this, 360, 900, 'hero'); hero.play('walk');
 *
 * Page images load under their atlas page name. Draws as an Extern: Phaser yields its GL state, then rebinds it.
 */
export function registerKineto(Phaser: PhaserNS) {
  const cache = new Map<string, { data: SkeletonData; atlas: TextureAtlas }>();

  class KinetoObject extends Phaser.GameObjects.Extern {
    readonly skeleton: Skeleton;
    readonly state: AnimationState;
    readonly atlas: TextureAtlas;
    timeScale = 1;
    /** Outline colour (0xRRGGBB) and width in scene px; null for none. */
    outline: { color: number; width: number } | null = null;
    private readonly tint: [number, number, number, number] = [1, 1, 1, 1];
    private readonly fill: [number, number, number, number] = [0, 0, 0, 1];

    constructor(scene: any, x: number, y: number, key: string, atlasKey = `${key}.atlas`) {
      super(scene);
      let hit = cache.get(key);
      if (!hit) {
        const atlas = new TextureAtlas(scene.cache.text.get(atlasKey));
        hit = { data: loadSkeletonData(scene.cache.binary.get(key) ?? scene.cache.json.get(key), atlas), atlas };
        cache.set(key, hit);
      }
      this.atlas = hit.atlas;
      this.skeleton = new Skeleton(hit.data);
      this.state = new AnimationState(new AnimationStateData(hit.data));
      (this as any).setPosition(x, y);
      this.skeleton.setupPose();
      this.skeleton.updateWorldTransform(Physics.reset);
    }

    play(name: string, loop = true, track = 0) { return this.state.setAnimation(track, name, loop); }

    setOutline(color: number | null, width = 3) { this.outline = color === null ? null : { color, width }; return this; }

    preUpdate(_time: number, delta: number) {
      const dt = (delta / 1000) * this.timeScale;
      this.state.update(dt);
      this.state.apply(this.skeleton);
      this.skeleton.update(dt);
      this.skeleton.updateWorldTransform(Physics.update);
    }

    /** Phaser 4: (renderer, drawingContext, calcMatrix). Phaser 3: (renderer, camera, calcMatrix). */
    render(renderer: any, context: any, m: any) {
      const r = rendererFor(renderer.gl);
      if (!this.bindPages(r)) return;
      const v4 = context.camera !== undefined;
      const width = v4 ? context.width : renderer.width, height = v4 ? context.height : renderer.height;
      const zoom = (v4 ? context.camera : context).zoom;
      this.tint[3] = (this as any).alpha ?? 1;
      const cmds = r.commands(this.skeleton, this.tint);
      if (this.outline) {
        // The silhouette stamped around, then the character on top.
        const { color, width: w } = this.outline;
        this.fill[0] = ((color >> 16) & 255) / 255; this.fill[1] = ((color >> 8) & 255) / 255; this.fill[2] = (color & 255) / 255;
        for (let i = 0; i < OUTLINE_DIRS; i++) {
          const a = (i / OUTLINE_DIRS) * Math.PI * 2;
          r.beginTransform(m.a, m.b, -m.c, -m.d, m.e + Math.cos(a) * w * zoom, m.f + Math.sin(a) * w * zoom, width, height);
          r.setFill(this.fill);
          r.drawCommands(cmds);
          r.end();
        }
      }
      // World is y-up; Phaser is y-down.
      r.beginTransform(m.a, m.b, -m.c, -m.d, m.e, m.f, width, height);
      r.drawCommands(cmds);
      r.end();
      renderer.resetTextures?.(true);
    }

    /** Points each page at Phaser's own GPU copy, so a page is on the GPU once. */
    private bindPages(r: WebGLRenderer): boolean {
      const textures = (this as any).scene.textures;
      for (const page of this.atlas.pages) {
        if (!textures.exists(page.name)) return false;
        const gl = textures.get(page.name).source[0].glTexture;
        r.usePage(page, gl.webGLTexture, gl.pma ?? true, gl.flipY ?? false);
      }
      return true;
    }
  }

  return {
    KinetoObject,
    /** Queues `<url><file>` (`.json` or `.skel`), `<url><key>.atlas` and its page images. Call in preload(). */
    preload(scene: any, key: string, url: string, file = `${key}.json`) {
      if (file.endsWith('.skel')) scene.load.binary(key, url + file);
      else scene.load.json(key, url + file);
      scene.load.text(`${key}.atlas`, `${url}${key}.atlas`);
      scene.load.once(`filecomplete-text-${key}.atlas`, (_k: string, _t: string, text: string) => {
        for (const page of new TextureAtlas(text).pages) {
          if (!scene.textures.exists(page.name)) scene.load.image(page.name, url + page.name);
        }
      });
    },
    add(scene: any, x: number, y: number, key: string, atlasKey?: string): KinetoObject {
      const o = new KinetoObject(scene, x, y, key, atlasKey);
      scene.add.existing(o);
      return o;
    },
  };
}
