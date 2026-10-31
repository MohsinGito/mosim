import type { RGBA } from './image';
import { opaqueBox } from './image';
import { overlaps } from './joints';
import type { RigSpec, XY } from './rigspec';

type Side = 'f' | 'b' | 'l' | 'r' | '';
interface Shape { c: XY; u: XY; lo: number; hi: number; thick: number; box: [number, number, number, number] }
interface P { name: string; img: RGBA; role: string; side: Side; g: Shape }
type Bone = RigSpec['bones'][number];

const SYN: Record<string, string> = {
  body: 'torso', chest: 'torso', pelvis: 'hip', hips: 'hip', eye: 'eyes', brows: 'brow', upper_arm: 'upperarm', lower_arm: 'forearm',
  calf: 'shin', paw: 'foot', shoe: 'foot', boot: 'foot', cape: 'scarf', cloak: 'scarf', ribbon: 'scarf', ponytail: 'hair', ears: 'ear',
};
const ROLES = new Set(['head', 'neck', 'torso', 'hip', 'arm', 'upperarm', 'forearm', 'hand', 'leg', 'thigh', 'shin', 'foot', 'eyes', 'mouth', 'brow', 'nose', 'jaw', 'ear', 'hair', 'tail', 'scarf', 'wing']);
const FACE = new Set(['eyes', 'mouth', 'brow', 'nose']);
const CHAIN = new Set(['hair', 'ear', 'tail', 'scarf', 'wing']);

const add = (a: XY, b: XY): XY => [a[0] + b[0], a[1] + b[1]];
const sub = (a: XY, b: XY): XY => [a[0] - b[0], a[1] - b[1]];
const mul = (a: XY, s: number): XY => [a[0] * s, a[1] * s];
const lerp = (a: XY, b: XY, t: number): XY => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const dist = (a: XY, b: XY) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const round = (p: XY): XY => [Math.round(p[0]), Math.round(p[1])];

function classify(name: string): { role: string; side: Side } {
  const n = name.toLowerCase();
  if (/_(fl|fr|bl|br)(_|$)/.test(n)) throw new Error(`${name}: quadrupeds aren't drafted yet. Write rig.json by hand (references/rig-spec.md)`);
  const m = /^(.*?)(?:_(f|b|l|r|front|back))?(?:_?\d+)?$/.exec(n)!;
  const side = ({ front: 'f', back: 'b' } as Record<string, Side>)[m[2]] ?? ((m[2] ?? '') as Side);
  const base = SYN[m[1]] ?? m[1];
  return { role: ROLES.has(base) ? base : 'extra', side };
}

/** Long axis through the opaque pixels, extent along it, and typical width across it. */
function measure(img: RGBA): Shape | null {
  const box = opaqueBox(img, 128);
  if (!box) return null;
  const xs: number[] = [], ys: number[] = [];
  for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) if (img.data[(y * img.width + x) * 4 + 3] >= 128) { xs.push(x); ys.push(y); }
  const n = xs.length;
  if (n < 3) return null;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let cxx = 0, cyy = 0, cxy = 0;
  for (let i = 0; i < n; i++) { const dx = xs[i] - mx, dy = ys[i] - my; cxx += dx * dx; cyy += dy * dy; cxy += dx * dy; }
  const t = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const u: XY = [Math.cos(t), Math.sin(t)];
  const along = new Float32Array(n), across = new Float32Array(n);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    along[i] = dx * u[0] + dy * u[1];
    across[i] = -dx * u[1] + dy * u[0];
    lo = Math.min(lo, along[i]); hi = Math.max(hi, along[i]);
  }
  // Median slice width, so a hand blob or foot doesn't count as the limb's thickness.
  const K = 12, smin = new Array(K).fill(Infinity), smax = new Array(K).fill(-Infinity);
  for (let i = 0; i < n; i++) {
    const k = Math.min(K - 1, Math.floor(((along[i] - lo) / Math.max(1e-6, hi - lo)) * K));
    smin[k] = Math.min(smin[k], across[i]); smax[k] = Math.max(smax[k], across[i]);
  }
  const widths = smin.map((v, k) => smax[k] - v).filter((w) => w > 0).sort((a, b) => a - b);
  return { c: [mx, my], u, lo, hi, thick: widths[Math.floor(widths.length / 2)] ?? 1, box: [box.x, box.y, box.x + box.w - 1, box.y + box.h - 1] };
}

/** Axis ends, nearer to `toward` first, pulled in from round ends by about half the width (after Rigby2D AutoRig). */
function ends(g: Shape, toward: XY) {
  const e1 = add(g.c, mul(g.u, g.lo)), e2 = add(g.c, mul(g.u, g.hi));
  const [near, far] = dist(e1, toward) <= dist(e2, toward) ? [e1, e2] : [e2, e1];
  const len = Math.max(1e-6, dist(near, far));
  const dir = mul(sub(far, near), 1 / len);
  const inset = Math.min(g.thick * 0.5, len * 0.25);
  return { near: add(near, mul(dir, inset)), far: sub(far, mul(dir, inset)), len };
}

/** Back to front when no reference says otherwise. */
function rank(p: P): number {
  const back = p.side === 'b' || p.side === 'r';
  const table: Record<string, number> = { wing: back ? 0 : 92, scarf: 1, tail: 2, hair: back ? 3 : 46, leg: back ? 5 : 30, thigh: back ? 5 : 30, shin: back ? 6 : 31, foot: back ? 7 : 32,
    arm: back ? 10 : 60, upperarm: back ? 10 : 60, forearm: back ? 11 : 61, hand: back ? 12 : 62, hip: 19, torso: 20, neck: 25, ear: back ? 38 : 44, head: 40, jaw: 41, extra: 45,
    eyes: 50, mouth: 51, brow: 52, nose: 53 };
  return table[p.role] ?? 45;
}

/** Slot order from reference.png: where two parts overlap, the one whose colour matches the reference is in front. */
function drawOrder(ps: P[], ref: RGBA | null): P[] {
  const above = new Map<P, Set<P>>(ps.map((p) => [p, new Set()]));
  if (ref) for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
    const a = ps[i], b = ps[j];
    const x0 = Math.max(a.g.box[0], b.g.box[0]), y0 = Math.max(a.g.box[1], b.g.box[1]), x1 = Math.min(a.g.box[2], b.g.box[2]), y1 = Math.min(a.g.box[3], b.g.box[3]);
    let va = 0, vb = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const o = (y * ref.width + x) * 4;
      if (a.img.data[o + 3] < 200 || b.img.data[o + 3] < 200 || ref.data[o + 3] < 200) continue;
      let da = 0, db = 0;
      for (let k = 0; k < 3; k++) { da += Math.abs(a.img.data[o + k] - ref.data[o + k]); db += Math.abs(b.img.data[o + k] - ref.data[o + k]); }
      if (da + 12 < db) va++; else if (db + 12 < da) vb++;
    }
    if (va >= 10 && va > vb * 2) above.get(a)!.add(b);
    else if (vb >= 10 && vb > va * 2) above.get(b)!.add(a);
  }
  // Kahn's sort: a part goes once everything under it is placed; ties and cycles fall back to rank.
  const out: P[] = [], left = new Set(ps);
  while (left.size) {
    const ready = [...left].filter((p) => [...above.get(p)!].every((q) => !left.has(q)));
    const pick = (ready.length ? ready : [...left]).sort((p, q) => rank(p) - rank(q) || p.name.localeCompare(q.name))[0];
    out.push(pick);
    left.delete(pick);
  }
  return out;
}

function segDist(p: XY, a: XY, b: XY) {
  const d = sub(b, a), l2 = d[0] * d[0] + d[1] * d[1];
  const t = l2 > 1e-9 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2)) : 0;
  return dist(p, add(a, mul(d, t)));
}

/** A draft rig.json for a biped (plus face, hair, ears, tails, scarves, wings) from parts on one canvas. */
export function autorig(name: string, parts: { name: string; img: RGBA }[], ref: RGBA | null) {
  const warnings: string[] = [];
  const ps: P[] = [];
  for (const part of parts) {
    if (part.name.includes('--')) continue;
    const g = measure(part.img);
    if (!g) { warnings.push(`${part.name}: empty, skipped`); continue; }
    ps.push({ ...part, ...classify(part.name), g });
  }
  const byRole = (role: string, side?: Side) => ps.filter((p) => p.role === role && (side === undefined || p.side === side)).sort((a, b) => b.g.thick * (b.g.hi - b.g.lo) - a.g.thick * (a.g.hi - a.g.lo));
  const [torso] = byRole('torso');
  if (!torso) throw new Error('No torso part (torso.png or body.png). AutoRig drafts bipeds; write rig.json by hand for other shapes');

  const bones: Bone[] = [], used = new Set(['root']);
  const owner = new Map<P, string[]>();
  const roles: Record<string, string | string[]> = {};
  const ik: NonNullable<RigSpec['ik']> = [];
  const physics: NonNullable<RigSpec['physics']> = [];
  const bone = (base: string, parent: string, at: XY, to?: XY) => {
    let n = base;
    for (let i = 2; used.has(n); i++) n = `${base}${i}`;
    used.add(n);
    bones.push({ name: n, parent, at: round(at), ...(to ? { to: round(to) } : {}) });
    return n;
  };
  const sfx = (s: Side) => (s ? `_${s}` : '');

  // Back: hip where the legs start, torso up to the head joint, a chest when the torso is tall.
  const t = ends(torso.g, [torso.g.c[0], 1e9]);
  const headPart = byRole('head')[0];
  const [neckPart] = byRole('neck');
  const tuck = headPart && !neckPart ? overlaps([headPart, torso])[0] : undefined;
  const neckBase: XY = tuck ? tuck.centroid : t.far;
  const legs = (['f', 'b', 'l', 'r', ''] as Side[]).map((s) => [...byRole('thigh', s), ...byRole('leg', s)][0]).filter(Boolean);
  const legTops = legs.map((p) => ends(p.g, t.near).near);
  const hipAt: XY = legTops.length ? mul(legTops.reduce(add), 1 / legTops.length) : t.near;
  const hip = bone('hip', 'root', hipAt);
  for (const p of byRole('hip')) owner.set(p, [hip]);
  const tall = t.len > torso.g.thick * 1.4;
  const trunkTop: XY = neckBase;
  const tb = bone('torso', hip, hipAt, tall ? lerp(hipAt, trunkTop, 0.5) : trunkTop);
  const chest = tall ? bone('chest', tb, lerp(hipAt, trunkTop, 0.5), trunkTop) : tb;
  owner.set(torso, tall ? [tb, chest] : [tb]);
  roles.hip = hip;
  roles.trunk = tall ? [tb, chest] : [tb];

  // Neck and head.
  let headJoint = neckBase, headParent = chest;
  if (neckPart) {
    const e = ends(neckPart.g, neckBase);
    headParent = bone('neck', chest, e.near, e.far);
    owner.set(neckPart, [headParent]);
    headJoint = e.far;
  }
  let head = headParent;
  if (headPart) {
    head = bone('head', headParent, headJoint, [headPart.g.c[0], headPart.g.box[1] + (headPart.g.box[3] - headPart.g.box[1]) * 0.1]);
    owner.set(headPart, [head]);
    roles.head = head;
  }

  // Face: a point bone per feature; the mouth rides the jaw.
  const [jawPart] = byRole('jaw');
  let jaw = head;
  if (jawPart) {
    const hinge = headPart ? overlaps([jawPart, headPart])[0]?.centroid : undefined;
    jaw = bone(jawPart.name, head, hinge ?? [jawPart.g.c[0], jawPart.g.box[1]], jawPart.g.c);
    owner.set(jawPart, [jaw]);
    roles.jaw = jaw;
  }
  for (const p of ps.filter((q) => FACE.has(q.role))) {
    const b = bone(p.name, p.role === 'mouth' ? jaw : head, p.g.c);
    owner.set(p, [b]);
    roles[p.role] ??= b;
  }

  // Limbs. A single arm or leg part is split at its middle and weighted over both bones.
  const limb = (names: string[], generic: string, side: Side, parent: string, anchor: XY) => {
    const pick = (r: string) => byRole(r, side)[0] as P | undefined;
    const chain = [pick(names[0]), pick(names[1]), pick(names[2])];
    const spare = byRole(generic, side).sort((a, b) => dist(a.g.c, anchor) - dist(b.g.c, anchor));
    for (const k of [0, 1]) if (!chain[k] && spare.length) chain[k] = spare.shift();
    const present = chain.filter((p): p is P => !!p);
    if (!present.length) return;
    const made: string[] = [];
    let prev = parent, from = anchor;
    present.forEach((p, k) => {
      const e = ends(p.g, from);
      const next = present[k + 1];
      const start = k === 0 ? e.near : from;
      const end = next ? lerp(e.far, ends(next.g, e.far).near, 0.5) : e.far;
      const isEnd = p === chain[2];
      if (p === chain[0] && !chain[1] && generic === 'leg') {
        // One-piece leg with its foot: the foot gets its own bone on the IK target, so it stays flat while the knee bends.
        const ankle = lerp(start, end, 0.66);
        const a = bone(names[0] + sfx(side), prev, start, lerp(start, end, 0.33));
        const b = bone(names[1] + sfx(side), a, lerp(start, end, 0.33), ankle);
        const toe: XY = [p.g.box[2] - (p.g.box[2] - p.g.box[0]) * 0.1, ankle[1] + (end[1] - ankle[1]) * 0.6];
        const f = bone(names[2] + sfx(side), `foot${sfx(side)}_target`, ankle, toe);
        owner.set(p, [a, b, f]);
        roles[names[2] + sfx(side)] = f;
        made.push(a, b);
        prev = b;
      } else if (p === chain[0] && !chain[1]) {
        const mid = lerp(start, end, 0.5);
        const a = bone(names[0] + sfx(side), prev, start, mid);
        const b = bone(names[1] + sfx(side), a, mid, end);
        owner.set(p, [a, b]);
        made.push(a, b);
        prev = b;
      } else {
        // With leg IK the foot hangs from the target, so it stays flat while the knee bends.
        const footOnTarget = isEnd && generic === 'leg' && made.length >= 2;
        const b = bone(names[chain.indexOf(p)] + sfx(side), footOnTarget ? `foot${sfx(side)}_target` : prev, start, end);
        owner.set(p, [b]);
        if (!isEnd) made.push(b);
        prev = b;
      }
      from = end;
    });
    const key = (generic === 'arm' ? 'arm' : 'leg') + sfx(side);
    if (made.length >= 2) roles[key] = made.slice(0, 2);
    else if (made.length) roles[key] = made[0];
    const endBone = chain[2] && owner.get(chain[2])?.[0];
    if (endBone) roles[(generic === 'arm' ? 'hand' : 'foot') + sfx(side)] = endBone;
    if (generic === 'leg' && made.length >= 2) {
      const [thigh, shin] = made.slice(0, 2).map((n) => bones.find((b) => b.name === n)!);
      const target = `foot${sfx(side)}_target`;
      used.add(target);
      bones.splice(bones.indexOf(thigh), 0, { name: target, parent: 'root', at: shin.to! });
      roles[target] = target;
      // Facing right: `-` folds the knee forward (+x). Always, since slightly-off art shouldn't flip knees.
      const hipP = thigh.at, knee = thigh.to!, ankle = shin.to!;
      const off = (knee[0] - hipP[0]) * (ankle[1] - hipP[1]) - (knee[1] - hipP[1]) * (ankle[0] - hipP[0]);
      if (Math.abs(off) > 0.03 * dist(hipP, ankle) ** 2 && off < 0) warnings.push(`${thigh.name}: knee is drawn bent backwards. Set its ik bend to "+" if that's meant (birds, digitigrade legs)`);
      ik.push({ bones: [thigh.name, shin.name], target, bend: '-' });
    }
  };
  const shoulder = lerp(hipAt, trunkTop, 0.85);
  for (const side of ['b', 'r', 'f', 'l', ''] as Side[]) {
    limb(['upperarm', 'forearm', 'hand'], 'arm', side, chest, shoulder);
    limb(['thigh', 'shin', 'foot'], 'leg', side, hip, hipAt);
  }

  // Chains: hair and ears from the head, scarves and wings from the chest, tails from the hip.
  for (const p of ps.filter((q) => CHAIN.has(q.role))) {
    const parent = p.role === 'hair' || p.role === 'ear' ? head : p.role === 'tail' ? hip : chest;
    const anchor = p.role === 'hair' || p.role === 'ear' ? headPart?.g.c ?? neckBase : p.role === 'tail' ? hipAt : neckBase;
    const e = ends(p.g, anchor);
    const ratio = e.len / Math.max(1, p.g.thick);
    const count = p.role === 'ear' ? 1 : p.role === 'wing' ? 3 : ratio > 3 ? 3 : ratio > 1.5 ? 2 : 1;
    const chain: string[] = [];
    let prev = parent;
    for (let k = 0; k < count; k++) chain.push((prev = bone(count > 1 ? `${p.name}_${k + 1}` : p.name, prev, lerp(e.near, e.far, k / count), lerp(e.near, e.far, (k + 1) / count))));
    owner.set(p, chain);
    const role = p.role === 'wing' || p.role === 'ear' ? p.name : p.role;
    roles[role] ??= chain.length > 1 ? chain : chain[0];
    if (p.role !== 'wing') chain.forEach((b, k) => physics.push({ bone: b, inertia: 0.6, strength: Math.max(40, 90 - 15 * k), damping: 0.85 }));
  }

  // Leftovers ride the nearest bone.
  const loose = ps.filter((p) => !owner.has(p));
  for (const p of loose) {
    let best = chest, bestD = Infinity;
    for (const b of bones) {
      if (b.name.endsWith('_target')) continue;
      const d = segDist(p.g.c, b.at, b.to ?? b.at);
      if (d < bestD) { best = b.name; bestD = d; }
    }
    owner.set(p, [best]);
  }
  if (loose.length) warnings.push(`not recognised, attached to the nearest bone: ${loose.map((p) => p.name).join(', ')}`);
  if (!ref) warnings.push('no reference.png: draw order is a guess from part names');

  const slots: RigSpec['slots'] = drawOrder(ps, ref).map((p) => {
    const own = owner.get(p)!;
    const mesh = own.length > 1 ? { bones: own } : p === torso ? (true as const) : undefined;
    return { part: p.name, bone: own[0], ...(mesh ? { mesh } : {}) };
  });

  const feet = bones.filter((b) => b.name.endsWith('_target')).map((b) => b.at[0]);
  const ground = Math.max(...ps.map((p) => p.g.box[3]));
  const origin: XY = [Math.round(feet.length ? feet.reduce((a, b) => a + b) / feet.length : torso.g.c[0]), ground];
  const spec: RigSpec = { name, canvas: [parts[0].img.width, parts[0].img.height], origin, scale: 1, fps: 30, bones, slots, ik, physics, roles };
  const report = slots.map((s) => {
    const p = ps.find((q) => q.name === s.part)!;
    return `${p.name.padEnd(14)} ${(p.role + sfx(p.side)).padEnd(12)} ${owner.get(p)!.join(' > ')}${s.mesh ? (s.mesh === true ? '  (mesh)' : '  (weighted mesh)') : ''}`;
  });
  return { spec, report, warnings };
}
