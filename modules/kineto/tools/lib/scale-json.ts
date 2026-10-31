import { readSkeleton } from '../../engine/doc/read';
import { writeSkeleton } from '../../engine/doc/write';

type J = Record<string, any>;

const LENGTH = new Set(['x', 'y']);
const unit = (prop: string, k: number) => (LENGTH.has(prop) ? k : 1);

/**
 * Kineto 4.3 JSON with every length times `k`: the same numbers core SkeletonJson scales when loaded with
 * `scale = k`, so a game loads it at scale 1. Returns a new object.
 */
export function scaleSkeletonJson(src: J, k: number): J {
  const json: J = structuredClone(src);
  const set = (o: J, key: string, def?: number) => {
    if (o[key] !== undefined) o[key] *= k;
    else if (def !== undefined) o[key] = def * k;
  };
  const sk = json.skeleton ?? (json.skeleton = {});
  for (const key of ['x', 'y', 'width', 'height']) set(sk, key);
  set(sk, 'referenceScale', 100);
  for (const b of json.bones ?? []) for (const key of ['length', 'x', 'y']) set(b, key);

  const paths = new Map<string, J>();
  for (const c of json.constraints ?? []) {
    switch (c.type) {
      case 'ik': set(c, 'softness'); break;
      case 'transform': scaleTransform(c, k); break;
      case 'path':
        paths.set(c.name, c);
        if (isFixed(c.positionMode)) set(c, 'position');
        if (pathSpacingScales(c)) set(c, 'spacing');
        break;
      case 'physics': set(c, 'limit', 5000); break;
      case 'slider':
        if (c.bone && c.property) {
          set(c, 'from');
          if (c.scale !== undefined || LENGTH.has(c.property)) c.scale = (c.scale ?? 1) / unit(c.property, k);
        }
        break;
    }
  }

  for (const skin of json.skins ?? []) {
    for (const atts of Object.values(skin.attachments ?? {}) as J[]) {
      for (const a of Object.values(atts) as J[]) scaleAttachment(a, k);
    }
  }

  for (const anim of Object.values(json.animations ?? {}) as J[]) {
    for (const tls of Object.values(anim.bones ?? {}) as J[]) {
      if (tls.translate) scaleKeys(tls.translate, ['x', 'y'], [true, true], k);
      if (tls.translatex) scaleKeys(tls.translatex, ['value'], [true], k);
      if (tls.translatey) scaleKeys(tls.translatey, ['value'], [true], k);
    }
    for (const keys of Object.values(anim.ik ?? {}) as J[][]) scaleKeys(keys, ['mix', 'softness'], [false, true], k);
    for (const [name, tls] of Object.entries(anim.path ?? {}) as [string, J][]) {
      const c = paths.get(name);
      if (tls.position && isFixed(c?.positionMode)) scaleKeys(tls.position, ['value'], [true], k);
      if (tls.spacing && c && pathSpacingScales(c)) scaleKeys(tls.spacing, ['value'], [true], k);
    }
    for (const skin of Object.values(anim.attachments ?? {}) as J[]) {
      for (const slot of Object.values(skin) as J[]) {
        for (const att of Object.values(slot) as J[]) {
          for (const key of att.deform ?? []) if (key.vertices) key.vertices = key.vertices.map((v: number) => v * k);
        }
      }
    }
  }
  return json;
}

/** Path spacing is a length in `length` (the default) and `fixed` modes. */
const pathSpacingScales = (c: J) => /^(length|fixed)$/i.test(c.spacingMode ?? 'length');
const isFixed = (mode: string | undefined) => /^fixed$/i.test(mode ?? '');

function scaleTransform(c: J, k: number) {
  for (const key of ['x', 'y']) if (c[key] !== undefined) c[key] *= k;
  for (const [fromName, from] of Object.entries(c.properties ?? {}) as [string, J][]) {
    const fu = unit(fromName, k);
    if (from.offset !== undefined) from.offset *= fu;
    for (const [toName, to] of Object.entries(from.to ?? {}) as [string, J][]) {
      const tu = unit(toName, k);
      if (to.offset !== undefined) to.offset *= tu;
      if (tu !== 1 || to.max !== undefined) to.max = (to.max ?? 1) * tu;
      if (tu !== fu) to.scale = ((to.scale ?? 1) * tu) / fu;
    }
  }
}

function scaleAttachment(a: J, k: number) {
  const type = a.type ?? 'region';
  for (const key of ['x', 'y', 'width', 'height']) if (typeof a[key] === 'number') a[key] *= k;
  if (type === 'region' || type === 'point') return;
  if (Array.isArray(a.vertices)) a.vertices = scaleVertices(a, k);
  if (type === 'path' && Array.isArray(a.lengths)) a.lengths = a.lengths.map((v: number) => v * k);
}

/** Unweighted: every value. Weighted (`count, (bone, x, y, weight) * count`): only x and y. */
function scaleVertices(a: J, k: number): number[] {
  const v: number[] = a.vertices;
  const count = a.type === 'mesh' ? a.uvs.length : (a.vertexCount ?? 0) * 2;
  if (v.length === count) return v.map((x) => x * k);
  const out = v.slice();
  for (let i = 0; i < out.length;) {
    const n = out[i++];
    for (let e = i + n * 4; i < e; i += 4) { out[i + 1] *= k; out[i + 2] *= k; }
  }
  return out;
}

/** Key values and the matching bezier `cy`s (4 numbers per value: cx1, cy1, cx2, cy2). */
function scaleKeys(keys: J[], fields: string[], lengths: boolean[], k: number) {
  for (const key of keys) {
    fields.forEach((f, i) => { if (lengths[i] && typeof key[f] === 'number') key[f] *= k; });
    if (!Array.isArray(key.curve)) continue;
    key.curve = key.curve.map((v: number, i: number) => (i % 2 === 1 && lengths[Math.floor(i / 4)] ? v * k : v));
  }
}

/** Older JSON (3.8 / 4.0-4.2) rewritten as 4.3, the layout `scaleSkeletonJson` reads. */
export const as43 = (json: J): J => (json.skeleton?.format?.startsWith('4.3') ? json : writeSkeleton(readSkeleton(json)));
