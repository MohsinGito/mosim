/**
 * Rigged 2D characters in Phaser (doc 19, A5): a container of `Mesh2D`s drawn from the shipped
 * rig (`characters/<id>.rig.json`) every frame. Actors use it like a sprite sheet character:
 * `{ "type": "sprite", "character": "wren", "clip": "idle" }`. Beats fire as they play: moments
 * and sounds through the scene plugin (`CLIP_EVENT`), `signal` beats as `RIG_SIGNAL`.
 */
import Phaser from "phaser";
import type { DrawCommand } from "../core/rig/draw";
import { type BeatEvent, type LivePlayOptions, LiveRig } from "../core/rig/live";
import type { Blend } from "../core/rig/model";
import type { ShippedRig } from "../core/rig/shipped";

/** Scene event for `signal` beats: `{ signal, character, move, sprite }` (gameplay hooks: `hit`). */
export const RIG_SIGNAL = "mosim:signal";
/** Scene event for every beat: `{ ...BeatEvent, character, sprite }` (fx, flash, camera). */
export const RIG_BEAT = "mosim:beat";

const BLENDS: Record<Blend, number> = {
  normal: Phaser.BlendModes.NORMAL,
  additive: Phaser.BlendModes.ADD,
  multiply: Phaser.BlendModes.MULTIPLY,
  screen: Phaser.BlendModes.SCREEN,
};

/** One texture per rig file (keyed by character and content), shared by every sprite. */
function textureKey(id: string, file: ShippedRig): string {
  const img = file.atlas.image;
  let h = 0;
  for (let i = 0; i < img.length; i += 97) h = (h * 31 + img.charCodeAt(i)) | 0;
  return `mosim-rig:${id}:${img.length}:${(h >>> 0).toString(36)}`;
}

/** Rig textures asked for and still decoding, per game. */
const askedTextures = new WeakMap<Phaser.Textures.TextureManager, Set<string>>();

/**
 * A playing rig. `play`, `queue`, `wear` and `reset` drive it; it advances on the scene's
 * update. The origin is the character's feet.
 */
export class RigSprite extends Phaser.GameObjects.Container {
  readonly character: string;
  readonly live: LiveRig;
  /** Playback speed (1 = authored). */
  timeScale = 1;
  private meshes: Phaser.GameObjects.Mesh2D[] = [];
  private key: string;
  private ready = false;
  private paused = false;

  constructor(scene: Phaser.Scene, character: string, file: ShippedRig) {
    super(scene, 0, 0);
    this.character = character;
    this.live = new LiveRig(file);
    this.key = textureKey(character, file);
    const h = this.live.height;
    this.setSize(h * 0.8, h);
    this.live.onBeat((e) => this.beat(e));
    if (scene.textures.exists(this.key)) this.ready = true;
    else {
      scene.textures.once(`${Phaser.Textures.Events.ADD_KEY}${this.key}`, () => {
        this.ready = true;
      });
      // A second sprite of the same rig may already have asked: the image decodes later, so
      // `exists` stays false until then and a second ask would clash.
      const asked = askedTextures.get(scene.textures) ?? new Set<string>();
      askedTextures.set(scene.textures, asked);
      if (!scene.textures.exists(this.key) && !asked.has(this.key)) {
        asked.add(this.key);
        scene.textures.once(`${Phaser.Textures.Events.ADD_KEY}${this.key}`, () =>
          asked.delete(this.key),
        );
        scene.textures.addBase64(this.key, file.atlas.image);
      }
    }
    scene.events.on(Phaser.Scenes.Events.UPDATE, this.tick, this);
    this.once(Phaser.GameObjects.Events.DESTROY, () => {
      scene.events.off(Phaser.Scenes.Events.UPDATE, this.tick, this);
    });
  }

  /** Plays a move by name (crossfades 0.1 s). False when the rig has no such move. */
  play(name: string, options: LivePlayOptions = {}): boolean {
    return this.live.play(name, options);
  }

  /** Plays a move after the current one ends (back to `idle` after an attack). */
  queue(name: string, options: LivePlayOptions = {}): this {
    this.live.queue(name, options);
    return this;
  }

  /** Wears outfits over the base. */
  wear(outfits: string[]): this {
    this.live.wear(outfits);
    return this;
  }

  /** After a teleport: dangles restart from the pose instead of swinging there. */
  reset(): this {
    this.live.reset();
    return this;
  }

  /** The move playing on a track, with its time. */
  current(track = 0): ReturnType<LiveRig["player"]["current"]> {
    return this.live.player.current(track);
  }

  /** A scene point in rig space (pixels, y up, feet at 0, 0). */
  toRig(x: number, y: number): { x: number; y: number } {
    const p = this.getWorldTransformMatrix().applyInverse(x, y);
    return { x: p.x, y: -p.y };
  }

  /** A rig-space point in the scene. */
  toScene(x: number, y: number): { x: number; y: number } {
    const p = this.getWorldTransformMatrix().transformPoint(x, -y);
    return { x: p.x, y: p.y };
  }

  /** Points a handle at a scene point every frame (a gun at the pointer) until `release`. */
  aim(handle: string, x: number, y: number, mix = 1): boolean {
    const p = this.toRig(x, y);
    return this.live.aim(handle, p.x, p.y, mix);
  }

  release(handle?: string): this {
    this.live.release(handle);
    return this;
  }

  /** Names of this rig's hit boxes holding a scene point. */
  hitsAt(x: number, y: number): string[] {
    const p = this.toRig(x, y);
    return this.live.hitsAt(p.x, p.y);
  }

  /** Where a point (muzzle, hand) is in the scene now, or null. */
  point(name: string): { x: number; y: number } | null {
    const p = this.live.point(name);
    return p ? this.toScene(p.x, p.y) : null;
  }

  pause(paused = true): this {
    this.paused = paused;
    return this;
  }

  private beat(e: BeatEvent): void {
    const events = this.scene?.events;
    if (!events) return;
    const at = this.parentContainer ?? this;
    events.emit(RIG_BEAT, { ...e, character: this.character, sprite: at });
    if (e.kind === "moment") events.emit("mosim:clip-event", { moment: e.value, sprite: at });
    else if (e.kind === "sound") events.emit("mosim:clip-event", { sound: e.value, sprite: at });
    else if (e.kind === "signal")
      events.emit(RIG_SIGNAL, {
        signal: e.value,
        character: this.character,
        move: e.move,
        sprite: at,
      });
  }

  private tick(_time: number, delta: number): void {
    if (!this.active) return;
    const dt = this.paused ? 0 : Math.min(0.1, (delta / 1000) * this.timeScale);
    const list = this.live.update(dt);
    if (this.ready) this.draw(list);
  }

  private mesh(i: number): Phaser.GameObjects.Mesh2D {
    let m = this.meshes[i];
    if (!m) {
      m = new Phaser.GameObjects.Mesh2D(this.scene, 0, 0, this.key, [], [], true);
      m.setRenderAsTriangles(true);
      this.meshes[i] = m;
      this.add(m);
    }
    return m;
  }

  /** Draw items as meshes: one per run of the same blend and colour, in draw order. */
  private draw(list: DrawCommand[]): void {
    let used = 0;
    let current: Phaser.GameObjects.Mesh2D | null = null;
    let runKey = "";
    let base = 0;
    let verts: number[] = [];
    let index: number[] = [];
    const flush = () => {
      if (!current) return;
      current.vertices = verts;
      current.indices = index;
      current.setVisible(index.length > 0);
    };
    for (const cmd of list) {
      if (cmd.kind !== "draw") continue; // clipping masks: not in game rigs (Mosim bodies have none)
      const [r, g, b, a] = cmd.color;
      const key = `${cmd.blend}|${r.toFixed(3)}|${g.toFixed(3)}|${b.toFixed(3)}|${a.toFixed(3)}`;
      if (!current || key !== runKey) {
        flush();
        current = this.mesh(used++);
        runKey = key;
        current.setBlendMode(BLENDS[cmd.blend] ?? Phaser.BlendModes.NORMAL);
        // Mesh2D multiplies by `tint` (Phaser's typings don't list it yet).
        (current as Phaser.GameObjects.Mesh2D & { tint: number }).tint =
          Phaser.Display.Color.GetColor(r * 255, g * 255, b * 255);
        current.setAlpha(a);
        verts = Array.isArray(current.vertices) ? current.vertices : [];
        index = Array.isArray(current.indices) ? current.indices : [];
        verts.length = 0;
        index.length = 0;
        base = 0;
      }
      const p = cmd.positions;
      const uv = cmd.uvs;
      const n = p.length / 2;
      for (let v = 0; v < n; v++) {
        // Rig space is y up; Phaser is y down.
        verts.push(p[v * 2] ?? 0, -(p[v * 2 + 1] ?? 0), uv[v * 2] ?? 0, uv[v * 2 + 1] ?? 0);
      }
      const t = cmd.triangles;
      for (let k = 0; k + 2 < t.length; k += 3) {
        index.push(base + (t[k] ?? 0), base + (t[k + 1] ?? 0), base + (t[k + 2] ?? 0), 0);
      }
      base += n;
    }
    flush();
    for (let i = used; i < this.meshes.length; i++) this.meshes[i]?.setVisible(false);
  }
}

/** The rig inside an actor node's holder (what `bind` gives game code), if it shows one. */
export function rigOf(
  obj: Phaser.GameObjects.GameObject | undefined | null,
): RigSprite | undefined {
  if (!obj) return undefined;
  if (obj instanceof RigSprite) return obj;
  if (obj instanceof Phaser.GameObjects.Container) {
    for (const child of obj.list) if (child instanceof RigSprite) return child;
  }
  return undefined;
}
