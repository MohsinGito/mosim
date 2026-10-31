import { get, isWeighted, need, rgba8888, writeVertices, type Ctx, type J } from './context';
import type { BinaryOutput } from './output';

const TYPE = { region: 0, boundingbox: 1, mesh: 2, linkedmesh: 3, path: 4, point: 5, clipping: 6 } as Record<string, number>;
const SKIN_COLOR = 0xfe9e4fff;
const CONSTRAINT_LISTS = ['ik', 'transform', 'path', 'physics', 'slider'];

/** Skins in binary order (see Ctx.skins). Mirrors core binary/attachments.ts. */
export function writeSkins(out: BinaryOutput, ctx: Ctx) {
  const skins: J[] = ctx.root.skins ?? [];
  const timelineSlots = linkedTimelineSlots(skins, ctx);
  const def = skins.find((s) => s.name === 'default');
  if (def && (def.bones?.length || CONSTRAINT_LISTS.some((k) => def[k]?.length))) {
    throw new Error('Binary export: the default skin can\'t hold skin bones or constraints; move them to a named skin');
  }
  if (def && ctx.skins.has('default')) writeAttachments(out, def, ctx, timelineSlots);
  else out.int(0);
  const named = skins.filter((s) => s !== def);
  out.int(named.length);
  for (const s of named) {
    out.string(s.name);
    if (ctx.nonessential) out.int32(rgba8888(s.color, SKIN_COLOR));
    const bones: string[] = s.bones ?? [];
    out.int(bones.length);
    for (const b of bones) out.int(need(ctx.bones, b, 'bone'));
    const constraints = CONSTRAINT_LISTS.flatMap((k) => ((s[k] ?? []) as string[]).map((n) => need(ctx.constraints, `${k}:${n}`, `${k} constraint`)));
    out.int(constraints.length);
    for (const c of constraints) out.int(c);
    writeAttachments(out, s, ctx, timelineSlots);
  }
}

function writeAttachments(out: BinaryOutput, skin: J, ctx: Ctx, timelineSlots: Map<J, number[]>) {
  const slots = Object.entries(skin.attachments ?? {}) as [string, J][];
  out.int(slots.length);
  for (const [slotName, atts] of slots) {
    const slotIndex = need(ctx.slots, slotName, 'slot');
    const entries = Object.entries(atts).filter(([, a]) => TYPE[get(a, 'type', 'region')] !== undefined);
    out.int(slotIndex);
    out.int(entries.length);
    for (const [placeholder, a] of entries) {
      out.stringRef(placeholder);
      writeAttachment(out, a, placeholder, slotIndex, ctx, timelineSlots.get(a) ?? []);
    }
  }
}

function writeAttachment(out: BinaryOutput, a: J, placeholder: string, slotIndex: number, ctx: Ctx, timelineSlots: number[]) {
  const type: string = get(a, 'type', 'region');
  const name: string = get(a, 'name', placeholder);
  const named = name !== placeholder ? 8 : 0;
  const path: string | undefined = a.path !== undefined && a.path !== name ? a.path : undefined;
  const color = rgba8888(a.color);
  const colored = color !== (0xffffffff | 0);
  const essentialColor = () => { if (ctx.nonessential) out.int32(rgba8888(a.color, 0)); };
  const head = (bits: number) => {
    out.byte(TYPE[type] | named | bits);
    if (named) out.stringRef(name);
  };
  const pathColorSequence = () => {
    if (path !== undefined) out.stringRef(path);
    if (colored) out.int32(color);
    if (a.sequence) {
      out.int(get(a.sequence, 'count', 0));
      out.int(get(a.sequence, 'start', 1));
      out.int(get(a.sequence, 'digits', 0));
      out.int(get(a.sequence, 'setup', 0));
    }
  };
  const base = (path !== undefined ? 16 : 0) | (colored ? 32 : 0) | (a.sequence ? 64 : 0);
  switch (type) {
    case 'region': {
      const rotation = get(a, 'rotation', 0);
      head(base | (rotation ? 128 : 0));
      pathColorSequence();
      if (rotation) out.float(rotation);
      for (const v of [get(a, 'x', 0), get(a, 'y', 0), get(a, 'scaleX', 1), get(a, 'scaleY', 1), a.width, a.height]) out.float(v);
      break;
    }
    case 'boundingbox':
      head(isWeighted(a.vertices, a.vertexCount) ? 16 : 0);
      writeVertices(out, a.vertices, a.vertexCount);
      essentialColor();
      break;
    case 'mesh': {
      const count = a.uvs.length / 2, hull = get(a, 'hull', 0);
      const triangles: number[] = a.triangles;
      if (triangles.length !== (count * 2 - hull - 2) * 3) {
        throw new Error(`Binary export: mesh ${name} has ${triangles.length / 3} triangles; .skel needs 2 * vertices - hull - 2 = ${count * 2 - hull - 2}`);
      }
      head(base | (isWeighted(a.vertices, count) ? 128 : 0));
      pathColorSequence();
      out.int(hull);
      writeVertices(out, a.vertices, count);
      for (const v of a.uvs) out.float(v);
      for (const t of triangles) out.int(t);
      out.int(timelineSlots.length);
      for (const s of timelineSlots) out.int(s);
      if (ctx.nonessential) {
        const edges: number[] = a.edges ?? [];
        out.int(edges.length);
        for (const e of edges) out.int(e);
        out.float(get(a, 'width', 0));
        out.float(get(a, 'height', 0));
      }
      break;
    }
    case 'linkedmesh': {
      head(base | (get(a, 'timelines', true) ? 128 : 0));
      pathColorSequence();
      out.int(a.slot ? need(ctx.slots, a.slot, 'slot') : slotIndex);
      out.int(need(ctx.skins, a.skin ?? 'default', 'skin'));
      out.stringRef(a.source);
      if (ctx.nonessential) {
        out.float(get(a, 'width', 0));
        out.float(get(a, 'height', 0));
      }
      break;
    }
    case 'path': {
      const count: number = a.vertexCount;
      head((get(a, 'closed', false) ? 16 : 0) | (get(a, 'constantSpeed', true) ? 32 : 0) | (isWeighted(a.vertices, count) ? 64 : 0));
      writeVertices(out, a.vertices, count);
      const lengths: number[] = a.lengths ?? [];
      for (let i = 0; i < count / 3; i++) out.float(lengths[i] ?? 0);
      essentialColor();
      break;
    }
    case 'point':
      head(0);
      for (const v of [get(a, 'rotation', 0), get(a, 'x', 0), get(a, 'y', 0)]) out.float(v);
      essentialColor();
      break;
    case 'clipping':
      head((isWeighted(a.vertices, a.vertexCount) ? 16 : 0) | (get(a, 'convex', false) ? 32 : 0) | (get(a, 'inverse', false) ? 64 : 0));
      // -1 reads back as no end slot, like a JSON clip without `end`.
      out.int(a.end ? need(ctx.slots, a.end, 'slot') : -1);
      writeVertices(out, a.vertices, a.vertexCount);
      essentialColor();
      break;
  }
}

/** JSON readers add a cross-slot linked mesh's slot to its source's timeline slots; binary stores that list on the source. */
function linkedTimelineSlots(skins: J[], ctx: Ctx): Map<J, number[]> {
  const out = new Map<J, number[]>();
  const byName = new Map(skins.map((s) => [s.name, s]));
  for (const skin of skins) {
    for (const [slotName, atts] of Object.entries(skin.attachments ?? {}) as [string, J][]) {
      const slotIndex = need(ctx.slots, slotName, 'slot');
      for (const a of Object.values(atts) as J[]) {
        if (a.type !== 'linkedmesh' || !get(a, 'timelines', true)) continue;
        const sourceSlot = a.slot ?? slotName;
        if (need(ctx.slots, sourceSlot, 'slot') === slotIndex) continue;
        const source = byName.get(a.skin ?? 'default')?.attachments?.[sourceSlot]?.[a.source];
        if (!source) throw new Error(`Binary export: linked mesh source ${a.source} not found`);
        const list = out.get(source) ?? [];
        if (!list.includes(slotIndex)) list.push(slotIndex);
        out.set(source, list);
      }
    }
  }
  return out;
}
