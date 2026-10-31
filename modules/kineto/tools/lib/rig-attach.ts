import type { Attachment, RegionAttachment } from '../../engine/doc/data';
import { outline, pointInPoly } from './contour';
import { alphaAt, crop, opaqueBox, type Box, type RGBA } from './image';
import { buildMesh, meshWeights } from './mesh';
import type { Part } from './parts';
import { round, type RigCtx } from './rig-bones';
import type { SlotSpec } from './rigspec-advanced';
import { pin, type BoneSeg } from './weights';

const PAD_PX = 3;

/** Region and mesh attachments from parts; collects the trimmed images to pack. */
export class Attacher {
  readonly images = new Map<string, RGBA>();
  readonly boxes = new Map<string, Box>();
  readonly warnings: string[] = [];
  private readonly parts: Map<string, Part>;
  private readonly outlines = new Map<string, ReturnType<typeof outline>>();
  private readonly parentOf: Map<string, string | null>;
  private readonly limbBones: Set<string>;

  constructor(private readonly ctx: RigCtx, parts: Part[]) {
    this.parts = new Map(parts.map((p) => [p.name, p]));
    const spec = ctx.spec;
    this.parentOf = new Map(spec.bones.map((b) => [b.name, b.name === 'root' ? null : b.parent ?? 'root']));
    this.limbBones = new Set([...(spec.ik ?? []).flatMap((c) => c.bones),
      ...spec.slots.flatMap((s) => (s.mesh && s.mesh !== true && (s.mesh.bones?.length ?? 0) > 1 ? s.mesh.bones! : []))]);
  }

  img(name: string): RGBA {
    return this.parts.get(name)!.img;
  }

  /** Opaque box of a part (padded), cropped into `images` under `region`. `box` forces a shared box (sequences). */
  trimmed(name: string, region = name, box?: Box): Box {
    if (!this.boxes.has(region)) {
      const img = this.img(name);
      const b = box ?? this.padded(name);
      this.boxes.set(region, b);
      this.images.set(region, crop(img, b));
    }
    return this.boxes.get(region)!;
  }

  padded(name: string): Box {
    const img = this.img(name);
    const b = opaqueBox(img);
    if (!b) throw new Error(`parts/${name}.png is empty`);
    const x = Math.max(0, b.x - PAD_PX), y = Math.max(0, b.y - PAD_PX);
    return { x, y, w: Math.min(img.width, b.x + b.w + PAD_PX) - x, h: Math.min(img.height, b.y + b.h + PAD_PX) - y };
  }

  region(slot: SlotSpec, partName: string, box = this.trimmed(partName)): RegionAttachment {
    const { ctx } = this;
    const wb = ctx.world.get(slot.bone)!;
    const [cx, cy] = ctx.toWorld([box.x + box.w / 2, box.y + box.h / 2]);
    const [lx, ly] = ctx.toLocal(wb, [cx, cy]);
    return {
      type: 'region', name: partName, path: partName, color: [1, 1, 1, 1], x: lx, y: ly, rotation: round(-wb.angle),
      scaleX: 1, scaleY: 1, width: box.w * ctx.scale, height: box.h * ctx.scale,
    };
  }

  /** Flipbook frames as one region: every frame cropped to their shared box, played by a sequence. */
  sequence(slot: SlotSpec, frames: string[], setup: number): RegionAttachment {
    const boxes = frames.map((f) => this.padded(f));
    const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
    const box = { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
    for (const f of frames) this.trimmed(f, f, box);
    const name = slot.name ?? slot.part!;
    const path = `${slot.part}--`;
    const att = this.region(slot, name, box);
    return { ...att, path, extra: { sequence: { count: frames.length, start: 1, digits: 0, setup } } };
  }

  attach(slotIndex: number, slot: SlotSpec, partName: string): Attachment {
    if (!slot.mesh) return this.region(slot, partName);
    const { ctx } = this;
    const box = this.trimmed(partName);
    const wb = ctx.world.get(slot.bone)!;
    const m = slot.mesh === true ? {} : slot.mesh;
    const names = m.bones?.length ? m.bones : [slot.bone];
    const segs: BoneSeg[] = names.map((n) => ctx.seg(n));
    const img = this.img(partName);
    const shape = buildMesh(img, box, segs, m.detail ?? 10);
    const rigid = names.length === 1 && names[0] === slot.bone;
    let vertices: number[];
    if (rigid) {
      vertices = shape.points.flatMap((p) => ctx.toLocal(wb, ctx.toWorld(p)));
    } else {
      const soft = m.soft ?? Math.max(6, Math.min(box.w, box.h) * 0.22);
      let ws = meshWeights(shape, segs, soft);
      const anchor = m.pin === false ? null : m.pin ?? this.parentOf.get(names[0]) ?? 'root';
      const covers = anchor && anchor !== 'root' && !names.includes(anchor) ? this.coversFor(slotIndex, anchor, names) : [];
      if (covers.length) {
        // Follow the covering part's bone when there is one, so a leaning or squashed body keeps the end tucked under.
        const glue = typeof m.pin === 'string' ? m.pin : (new Set(covers.map((c) => c.bone)).size === 1 ? covers[0].bone : anchor!);
        ws = ws.map((w, i) => pin(shape.points[i], w, ctx.boneIndex(glue), covers.map((c) => c.poly), soft));
        if (this.flatCut(img, box, segs[0], names[0], covers)) {
          this.warnings.push(`${partName}: the part over its top is cut straight across it, so a swing can show a corner. Ask for a curved fill (art-request.md, Joints)`);
        }
      }
      vertices = [];
      shape.points.forEach((p, i) => {
        vertices.push(ws[i].length);
        for (const [bi, w] of ws[i]) vertices.push(bi, ...ctx.toLocal(ctx.byIndex(bi), ctx.toWorld(p)), w);
      });
    }
    return {
      type: 'mesh', name: partName, path: partName, color: [1, 1, 1, 1], uvs: shape.uvs.map(round4), triangles: shape.triangles,
      vertices, weighted: !rigid, hull: shape.hull, edges: shape.edges, width: box.w * ctx.scale, height: box.h * ctx.scale,
    };
  }

  /** Body parts drawn over this slot that a limb hanging off `anchor` tucks under. */
  private coversFor(slotIndex: number, anchor: string, chain: string[]) {
    return this.ctx.spec.slots.slice(slotIndex + 1)
      .filter((s) => s.part && !s.hidden && !s.clip && !s.sequence && !chain.includes(s.bone)
        && (s.bone === anchor || (this.parentOf.get(s.bone) === anchor && !this.limbBones.has(s.bone))))
      .map((s) => {
        const img = this.img(s.part!);
        if (!this.outlines.has(s.part!)) this.outlines.set(s.part!, outline(img));
        return { poly: this.outlines.get(s.part!)!, img, bone: s.bone };
      });
  }

  /** A long straight body edge with light fill on it (no outline) across a leg top is a flat cut; it shows a corner once the leg swings. */
  private flatCut(img: RGBA, box: Box, seg: BoneSeg, top: string, covers: { poly: [number, number][]; img: RGBA }[]): boolean {
    if (!(this.ctx.spec.ik ?? []).some((c) => c.bones.includes(top))) return false;
    const limb = outline(img);
    const [bx, by] = [seg.b[0] - seg.a[0], seg.b[1] - seg.a[1]];
    return covers.some(({ poly: c, img: ci }) => c.some((a, k) => {
      const b = c[(k + 1) % c.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const across = Math.abs((b[0] - a[0]) * bx + (b[1] - a[1]) * by) / (len * Math.hypot(bx, by) || 1) < 0.7;
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (!(len > box.w * 0.15 && across && pointInPoly(mid, limb))) return false;
      const [nx, ny] = [-(b[1] - a[1]) / len, (b[0] - a[0]) / len];
      const inner = [3, -3].map((d) => [Math.round(mid[0] + nx * d), Math.round(mid[1] + ny * d)]).find(([x, y]) => alphaAt(ci, x, y) > 128);
      if (!inner) return false;
      const i = (inner[1] * ci.width + inner[0]) * 4;
      return (ci.data[i] + ci.data[i + 1] + ci.data[i + 2]) / 3 > 140;
    }));
  }
}

const round4 = (v: number) => Math.round(v * 1e5) / 1e5;
