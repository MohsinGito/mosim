/** A small `Points` emitter: one-shot bursts for feel, looping fields for `particles` nodes. */
import type { Object3D, Texture } from "three";
import { AdditiveBlending, BufferAttribute, BufferGeometry, Points, PointsMaterial } from "three";
import type { Loop } from "./loop";

interface Preset {
  colors: number[];
  /** px per second, like the Phaser presets. */
  speed: [number, number];
  /** px per second², +down. */
  gravity: number;
  /** ms. */
  life: number;
}

export const PRESETS: Record<string, Preset> = {
  embers: { colors: [0xff9a3c, 0xffd27a, 0xff6a2c], speed: [60, 220], gravity: -80, life: 700 },
  sparks: { colors: [0xffffff, 0xfff3dc], speed: [200, 420], gravity: 300, life: 450 },
  snow: { colors: [0xffffff, 0xdff3ff], speed: [20, 80], gravity: 40, life: 1600 },
  confetti: {
    colors: [0xff6b6b, 0xffd93d, 0x6bcb77, 0x4d96ff],
    speed: [180, 380],
    gravity: 500,
    life: 1100,
  },
};

function attached(o: Object3D): boolean {
  let p: Object3D | null = o;
  while (p.parent) p = p.parent;
  return (p as { isScene?: boolean }).isScene === true;
}

export class Emitter extends Points<BufferGeometry, PointsMaterial> {
  private vel: Float32Array;
  private age: Float32Array;
  private lifeOf: Float32Array;
  private preset: Preset;
  private wasAttached = false;

  /**
   * @param unit px per world unit (preset speeds are in px).
   * @param loop respawn particles as they die (a `particles` node) instead of one burst.
   */
  constructor(
    clock: Loop,
    preset: string | undefined,
    readonly total: number,
    private readonly unit: number,
    private readonly looping: boolean,
    /** Drawn art for each particle (white, so it keeps its own colours), instead of a dot. */
    private readonly art?: { map: Texture; size: number; tint: number | undefined },
  ) {
    const geo = new BufferGeometry();
    const pos = new Float32Array(total * 3);
    const col = new Float32Array(total * 3);
    geo.setAttribute("position", new BufferAttribute(pos, 3));
    geo.setAttribute("color", new BufferAttribute(col, 3));
    super(
      geo,
      new PointsMaterial({
        size: (art ? 32 * art.size : 12) / unit,
        vertexColors: true,
        ...(art ? { map: art.map } : {}),
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
      }),
    );
    this.name = "particles";
    this.frustumCulled = false;
    this.preset = PRESETS[preset ?? ""] ?? (PRESETS.embers as Preset);
    this.vel = new Float32Array(total * 3);
    this.age = new Float32Array(total);
    this.lifeOf = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      this.spawn(i);
      // A field starts mid-flight, a burst all at once.
      if (looping) this.age[i] = Math.random() * (this.lifeOf[i] ?? 0);
    }
    const off = clock.onTick((dt) => {
      if (!this.update(dt)) {
        off();
        this.removeFromParent();
        this.geometry.dispose();
        this.material.dispose();
      }
    });
  }

  private spawn(i: number): void {
    const p = this.preset;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    const s = (p.speed[0] + Math.random() * (p.speed[1] - p.speed[0])) / this.unit;
    this.vel.set(
      [s * Math.sin(phi) * Math.cos(theta), s * Math.cos(phi), s * Math.sin(phi) * Math.sin(theta)],
      i * 3,
    );
    (this.geometry.attributes.position as BufferAttribute).array.set([0, 0, 0], i * 3);
    const c = this.art
      ? (this.art.tint ?? 0xffffff)
      : (p.colors[Math.floor(Math.random() * p.colors.length)] ?? 0xffffff);
    (this.geometry.attributes.color as BufferAttribute).array.set(
      [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255],
      i * 3,
    );
    this.age[i] = 0;
    this.lifeOf[i] = p.life * (0.7 + Math.random() * 0.3);
  }

  /** Advances by `dt` seconds; false once a burst is over or a field left the scene. */
  update(dt: number): boolean {
    if (attached(this)) this.wasAttached = true;
    else if (this.wasAttached) return false;
    const pos = this.geometry.attributes.position as BufferAttribute;
    const arr = pos.array as Float32Array;
    const g = -this.preset.gravity / this.unit;
    let alive = 0;
    let oldest = 0;
    for (let i = 0; i < this.total; i++) {
      const life = this.lifeOf[i] ?? 1;
      let age = (this.age[i] ?? 0) + dt * 1000;
      if (age >= life) {
        if (!this.looping) continue;
        this.spawn(i);
        age = 0;
      }
      this.age[i] = age;
      alive++;
      oldest = Math.max(oldest, age / life);
      const v = i * 3;
      this.vel[v + 1] = (this.vel[v + 1] ?? 0) + g * dt;
      for (let k = 0; k < 3; k++) arr[v + k] = (arr[v + k] ?? 0) + (this.vel[v + k] ?? 0) * dt;
    }
    pos.needsUpdate = true;
    if (!this.looping) this.material.opacity = Math.max(0, 1 - oldest);
    return this.looping || alive > 0;
  }
}
