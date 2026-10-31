import type { PathAttachment, RawConstraint, TransformData } from '../../engine/doc/data';
import { r } from '../../engine/doc/write';
import { round, type RigCtx } from './rig-bones';
import { type PathSpec, type Prop, PROPS, type TransformSpec } from './rigspec-advanced';
import { weigh } from './weights';

const MIX_KEY: Record<Prop, keyof TransformData> = {
  rotate: 'mixRotate', x: 'mixX', y: 'mixY', scaleX: 'mixScaleX', scaleY: 'mixScaleY', shearY: 'mixShearY',
};
const OFFSET_KEY: Record<Prop, 'rotation' | 'x' | 'y' | 'scaleX' | 'scaleY' | 'shearY'> = { rotate: 'rotation', x: 'x', y: 'y', scaleX: 'scaleX', scaleY: 'scaleY', shearY: 'shearY' };
const PATH_SOFT_PX = 24;
const BEZIER_STEPS = 64;

const isPx = (p: string) => p === 'x' || p === 'y';

/** Transform constraint with 4.3 `properties`; x/y amounts in canvas px become world units. */
export function buildTransform(ctx: RigCtx, c: TransformSpec, order: number, skin: boolean): TransformData {
  const s = ctx.scale;
  const props: Record<string, { offset?: number; to: Record<string, Record<string, number>> }> = {};
  for (const p of c.copy ?? []) (props[p] ??= { to: {} }).to[p] = {};
  for (const [from, tos] of Object.entries(c.map ?? {})) {
    for (const [to, link] of Object.entries(tos ?? {})) {
      const o: Record<string, number> = {};
      const unit = isPx(to) ? s : 1;
      if (link?.scale !== undefined) o.scale = r((link.scale * unit) / (isPx(from) ? s : 1));
      if (link?.offset !== undefined) o.offset = r(link.offset * unit);
      if (link?.max !== undefined) o.max = r(link.max * unit);
      (props[from] ??= { to: {} }).to[to] = o;
    }
  }
  const driven = new Set(Object.values(props).flatMap((f) => Object.keys(f.to)));
  const mixOf = (p: Prop) => (!driven.has(p) ? 0 : typeof c.mix === 'number' ? c.mix : c.mix?.[p] ?? 1);
  const out: TransformData = {
    name: c.name ?? `transform_${c.bones[0]}`, order, bones: c.bones.map(ctx.boneIndex), target: ctx.boneIndex(c.source),
    rotation: 0, x: 0, y: 0, scaleX: 0, scaleY: 0, shearY: 0,
    mixRotate: 0, mixX: 0, mixY: 0, mixScaleX: 0, mixScaleY: 0, mixShearY: 0,
    local: c.local ?? false, relative: c.additive ?? false, skin, properties: props,
    extra: c.clamp ? { clamp: true } : undefined,
  };
  for (const p of PROPS) {
    (out[MIX_KEY[p]] as number) = mixOf(p);
    out[OFFSET_KEY[p]] = round((c.offset?.[p] ?? 0) * (isPx(p) ? s : 1));
  }
  return out;
}

/** Path constraint over a bone chain; positions and spacings in px (fixed/length modes) become world units. */
export function buildPathConstraint(ctx: RigCtx, p: PathSpec, order: number, skin: boolean): RawConstraint {
  const s = ctx.scale;
  const positionMode = p.positionMode ?? 'percent', spacingMode = p.spacingMode ?? 'length';
  const raw: Record<string, unknown> = {
    type: 'path', name: p.name, bones: p.bones, slot: p.name, positionMode, spacingMode, rotateMode: p.rotateMode ?? 'tangent',
    rotation: p.rotation ?? 0, position: r((p.position ?? 0) * (positionMode === 'fixed' ? s : 1)),
    spacing: r((p.spacing ?? 0) * (spacingMode === 'length' || spacingMode === 'fixed' ? s : 1)),
    mixRotate: p.mixRotate ?? 1, mixX: p.mixX ?? 1, mixY: p.mixY ?? p.mixX ?? 1,
  };
  if (skin) raw.skin = true;
  return { type: 'path', name: p.name, order, raw };
}

/** Path attachment: per anchor [in handle, anchor, out handle], plus cumulative curve lengths. */
export function buildPathAttachment(ctx: RigCtx, p: PathSpec): PathAttachment {
  const closed = p.closed ?? false;
  const pts = handles(p.points, closed);
  const world = pts.map((q) => ctx.toWorld(q));
  let vertices: number[];
  if (p.weights?.length) {
    const segs = p.weights.map(ctx.seg);
    vertices = pts.flatMap((q, i) => {
      const ws = weigh(q, segs, PATH_SOFT_PX);
      return [ws.length, ...ws.flatMap(([bi, w]) => [bi, ...ctx.toLocal(ctx.byIndex(bi), world[i]), w])];
    });
  } else {
    const wb = ctx.world.get(p.bone ?? 'root')!;
    vertices = world.flatMap((q) => ctx.toLocal(wb, q));
  }
  const raw: Record<string, unknown> = { type: 'path', vertexCount: pts.length, vertices, lengths: lengths(world) };
  if (closed) raw.closed = true;
  if (p.constantSpeed === false) raw.constantSpeed = false;
  return { type: 'path', name: p.name, raw };
}

type XY = [number, number];

/** Anchors [x, y] get smooth (Catmull-Rom) handles; [x, y, inX, inY, outX, outY] keep theirs. */
function handles(points: number[][], closed: boolean): XY[] {
  const n = points.length;
  const at = (i: number): XY => {
    const q = points[closed ? (i + n) % n : Math.max(0, Math.min(n - 1, i))];
    return [q[0], q[1]];
  };
  return points.flatMap((q, i) => {
    if (q.length === 6) return [[q[2], q[3]], [q[0], q[1]], [q[4], q[5]]] as XY[];
    const [a, b] = [at(i - 1), at(i + 1)];
    const tx = (b[0] - a[0]) / 6, ty = (b[1] - a[1]) / 6;
    return [[q[0] - tx, q[1] - ty], [q[0], q[1]], [q[0] + tx, q[1] + ty]] as XY[];
  });
}

/** Running length at the end of each curve, closing curve last (one per anchor). */
function lengths(w: XY[]): number[] {
  const n = w.length / 3, out: number[] = [];
  let total = 0;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const [p0, c0, c1, p1] = [w[i * 3 + 1], w[i * 3 + 2], w[j * 3], w[j * 3 + 1]];
    let [px, py] = p0;
    for (let k = 1; k <= BEZIER_STEPS; k++) {
      const t = k / BEZIER_STEPS, u = 1 - t;
      const x = u * u * u * p0[0] + 3 * u * u * t * c0[0] + 3 * u * t * t * c1[0] + t * t * t * p1[0];
      const y = u * u * u * p0[1] + 3 * u * u * t * c0[1] + 3 * u * t * t * c1[1] + t * t * t * p1[1];
      total += Math.hypot(x - px, y - py);
      [px, py] = [x, y];
    }
    out.push(r(total));
  }
  return out;
}
