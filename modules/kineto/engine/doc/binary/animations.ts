import { colorBytes, enumIndex, get, need, rgba8888, type Ctx, type J } from './context';
import { writeConstraintTimelines } from './constraint-timelines';
import { bezierCount, floats, writeCurve, writeKeys } from './curves';
import type { BinaryOutput } from './output';

const SLOT = { attachment: 0, rgba: 1, rgb: 2, rgba2: 3, rgb2: 4, alpha: 5 } as Record<string, number>;
const BONE = {
  rotate: 0, translate: 1, translatex: 2, translatey: 3, scale: 4, scalex: 5, scaley: 6, shear: 7, shearx: 8, sheary: 9, inherit: 10,
} as Record<string, number>;
const BONE_DEFAULT = { scale: 1, scalex: 1, scaley: 1 } as Record<string, number>;
const INHERIT = ['Normal', 'OnlyTranslation', 'NoRotationOrReflection', 'NoScale', 'NoScaleOrReflection'];
const SEQUENCE_MODE = ['hold', 'once', 'loop', 'pingpong', 'onceReverse', 'loopReverse', 'pingpongReverse'];

const timelinesOf = (map: J | undefined, known: Record<string, number>) =>
  (Object.entries(map ?? {}) as [string, J][]).map(([name, tl]) => [name, (Object.entries(tl) as [string, J[]][])
    .filter(([t, keys]) => known[t] !== undefined && keys?.length)] as const).filter(([, list]) => list.length);

/** One animation, mirroring core binary/animations.ts. Values default the way core json/animations.ts does. */
export function writeAnimation(out: BinaryOutput, anim: J, ctx: Ctx) {
  const body = out.child();
  let count = 0;
  const slots = timelinesOf(anim.slots, SLOT);
  body.int(slots.length);
  for (const [slot, list] of slots) {
    body.int(need(ctx.slots, slot, 'slot'));
    body.int(list.length);
    for (const [type, keys] of list) {
      body.byte(SLOT[type]);
      writeSlotTimeline(body, type, keys);
      count++;
    }
  }
  const bones = timelinesOf(anim.bones, BONE);
  body.int(bones.length);
  for (const [bone, list] of bones) {
    body.int(need(ctx.bones, bone, 'bone'));
    body.int(list.length);
    for (const [type, keys] of list) {
      body.byte(BONE[type]);
      if (type === 'inherit') {
        body.int(keys.length);
        for (const key of keys) {
          body.float(key.time ?? 0);
          body.byte(enumIndex(INHERIT, get(key, 'inherit', 'normal')));
        }
      } else if (['translate', 'scale', 'shear'].includes(type)) {
        writeKeys(body, keys, 2, floats(body, ['x', 'y'], [BONE_DEFAULT[type] ?? 0, BONE_DEFAULT[type] ?? 0]));
      } else writeKeys(body, keys, 1, floats(body, ['value'], [BONE_DEFAULT[type] ?? 0]));
      count++;
    }
  }
  count += writeConstraintTimelines(body, anim, ctx);
  count += writeAttachmentTimelines(body, anim, ctx);
  count += writeDrawOrders(body, anim, ctx);
  count += writeEvents(body, anim, ctx);
  out.int(count);
  out.append(body);
  if (ctx.nonessential) out.int32(rgba8888(anim.color));
}

function writeSlotTimeline(out: BinaryOutput, type: string, keys: J[]) {
  const bytes = (hex: string, n: number) => { for (const b of colorBytes(hex).slice(0, n)) out.byte(b); };
  switch (type) {
    case 'attachment':
      out.int(keys.length);
      for (const key of keys) {
        out.float(key.time ?? 0);
        out.stringRef(get(key, 'name', null));
      }
      return;
    case 'rgba': return writeKeys(out, keys, 4, (k) => bytes(k.color, 4));
    case 'rgb': return writeKeys(out, keys, 3, (k) => bytes(k.color, 3));
    case 'rgba2': return writeKeys(out, keys, 7, (k) => { bytes(k.light, 4); bytes(k.dark, 3); });
    case 'rgb2': return writeKeys(out, keys, 6, (k) => { bytes(k.light, 3); bytes(k.dark, 3); });
    case 'alpha': return writeKeys(out, keys, 1, (k) => out.byte(Math.round(Math.min(1, Math.max(0, k.value ?? 0)) * 255)));
  }
}

function writeAttachmentTimelines(out: BinaryOutput, anim: J, ctx: Ctx): number {
  let count = 0;
  const skins = Object.entries(anim.attachments ?? {}) as [string, J][];
  out.int(skins.length);
  for (const [skin, slots] of skins) {
    out.int(need(ctx.skins, skin, 'skin'));
    const slotList = Object.entries(slots) as [string, J][];
    out.int(slotList.length);
    for (const [slot, atts] of slotList) {
      out.int(need(ctx.slots, slot, 'slot'));
      const entries = (Object.entries(atts) as [string, J][]).flatMap(([att, tls]) =>
        (Object.entries(tls) as [string, J[]][]).filter(([t, keys]) => (t === 'deform' || t === 'sequence') && keys?.length)
          .map(([t, keys]) => [att, t, keys] as const));
      out.int(entries.length);
      for (const [att, type, keys] of entries) {
        out.stringRef(att);
        out.byte(type === 'deform' ? 0 : 1);
        if (type === 'deform') {
          writeDeform(out, keys);
        } else {
          out.int(keys.length);
          let delay = 0;
          for (const key of keys) {
            delay = get(key, 'delay', delay);
            out.float(key.time ?? 0);
            out.int32(SEQUENCE_MODE.indexOf(get(key, 'mode', 'hold')) | (get(key, 'index', 0) << 4));
            out.float(delay);
          }
        }
        count++;
      }
    }
  }
  return count;
}

/** Unlike other curve timelines, a deform key's curve comes before its vertices. */
function writeDeform(out: BinaryOutput, keys: J[]) {
  out.int(keys.length);
  out.int(bezierCount(keys, 1));
  keys.forEach((key, i) => {
    out.float(key.time ?? 0);
    if (i > 0) writeCurve(out, keys[i - 1], 1);
    const vertices: number[] | undefined = key.vertices;
    out.int(vertices?.length ?? 0);
    if (!vertices?.length) return;
    out.int(get(key, 'offset', 0));
    for (const v of vertices) out.float(v);
  });
}

function writeDrawOrder(out: BinaryOutput, key: J, index: (slot: string) => number) {
  out.float(key.time ?? 0);
  const offsets: J[] = key.offsets ?? [];
  out.int(offsets.length);
  for (const o of offsets) {
    out.int(index(o.slot));
    out.int(o.offset);
  }
}

function writeDrawOrders(out: BinaryOutput, anim: J, ctx: Ctx): number {
  const keys: J[] = anim.drawOrder ?? [];
  out.int(keys.length);
  for (const key of keys) writeDrawOrder(out, key, (s) => need(ctx.slots, s, 'slot'));
  const folders: J[] = anim.drawOrderFolder ?? [];
  out.int(folders.length);
  for (const f of folders) {
    const slots: string[] = get(f, 'slots', []);
    out.int(slots.length);
    for (const s of slots) out.int(need(ctx.slots, s, 'slot'));
    const fkeys: J[] = get(f, 'keys', []);
    out.int(fkeys.length);
    for (const key of fkeys) writeDrawOrder(out, key, (s) => slots.indexOf(s));
  }
  return (keys.length ? 1 : 0) + folders.length;
}

function writeEvents(out: BinaryOutput, anim: J, ctx: Ctx): number {
  const keys: J[] = anim.events ?? [];
  out.int(keys.length);
  for (const key of keys) {
    const { index, json: e } = need(ctx.events, key.name, 'event');
    out.float(key.time ?? 0);
    out.int(index);
    out.int(get(key, 'int', get(e, 'int', 0)), false);
    out.float(get(key, 'float', get(e, 'float', 0)));
    out.string(get<string | null>(key, 'string', null));
    if (e.audio) {
      const volume = get(e, 'volume', 1);
      out.float(get(key, 'volume', volume));
      // Core's JSON reader falls back to the event's volume for a missing balance.
      out.float(get(key, 'balance', volume));
    }
  }
  return keys.length ? 1 : 0;
}
