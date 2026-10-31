import type { Animation, AttachmentTimeline, Curve, CurveTimeline, Timeline } from '../../engine/doc/data';

const EPS = 1e-6;

/**
 * Drops keys that change nothing: a key inside a flat run, a key on a straight line between linear neighbours,
 * a repeated attachment. The first key stays (before it the setup pose shows), so sampled output is the same.
 */
export function reduceKeys(anim: Animation): Animation {
  return { ...anim, timelines: anim.timelines.map(reduceTimeline) };
}

function reduceTimeline(tl: Timeline): Timeline {
  if (tl.kind === 'attachment') return reduceAttachment(tl);
  if ('stride' in tl) return reduceCurve(tl);
  return tl;
}

function reduceAttachment(tl: AttachmentTimeline): AttachmentTimeline {
  const keep = tl.names.map((n, i) => i === 0 || n !== tl.names[i - 1]);
  return { ...tl, times: tl.times.filter((_, i) => keep[i]), names: tl.names.filter((_, i) => keep[i]) };
}

function reduceCurve(tl: CurveTimeline): CurveTimeline {
  const s = tl.stride;
  const times = [...tl.times], curves = [...tl.curves];
  const values = Array.from({ length: times.length }, (_, i) => tl.values.slice(i * s, (i + 1) * s));
  const flags = tl.flags ? [...tl.flags] : undefined;
  const same = (a: number, b: number) =>
    values[a].every((v, c) => Math.abs(v - values[b][c]) < EPS) && JSON.stringify(flags?.[a]) === JSON.stringify(flags?.[b]);
  const flat = (i: number) => same(i, i + 1) && (typeof curves[i] === 'string' || values[i].every((v, c) => {
    const curve = curves[i] as number[];
    return Math.abs(curve[c * 4 + 1] - v) < EPS && Math.abs(curve[c * 4 + 3] - v) < EPS;
  }));
  const onLine = (i: number) => curves[i - 1] === 'linear' && curves[i] === 'linear' && JSON.stringify(flags?.[i - 1]) === JSON.stringify(flags?.[i])
    && JSON.stringify(flags?.[i]) === JSON.stringify(flags?.[i + 1]) && values[i].every((v, c) => {
      const f = (times[i] - times[i - 1]) / (times[i + 1] - times[i - 1]);
      return Math.abs(values[i - 1][c] + (values[i + 1][c] - values[i - 1][c]) * f - v) < EPS;
    });
  const drop = (i: number, curve: Curve) => {
    times.splice(i, 1); values.splice(i, 1); flags?.splice(i, 1);
    curves.splice(i - 1, 2, curve);
  };
  for (let i = 1; i < times.length;) {
    const last = i === times.length - 1;
    if (flat(i - 1) && (last || flat(i))) drop(i, 'linear');
    else if (!last && flat(i - 1) && curves[i] === 'stepped') drop(i, 'stepped');
    else if (!last && onLine(i)) drop(i, 'linear');
    else i++;
  }
  return { ...tl, times, values: values.flat(), curves, ...(flags ? { flags } : {}) };
}
