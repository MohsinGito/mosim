type J = Record<string, any>;

/**
 * Copies animations from an old export into a new one, dropping parts that point at vanished bones, slots or meshes.
 * Keeps their kineto notes (compile hashes, loop flags), so `motion` still sees editor changes.
 */
export function keepAnimations(old: J, next: J): { count: number; warnings: string[] } {
  const warnings: string[] = [];
  const bones = new Set<string>((next.bones ?? []).map((b: J) => b.name));
  const slots = new Set<string>((next.slots ?? []).map((s: J) => s.name));
  // 4.3 lists every constraint in `constraints` with a type; older files had one array per type.
  const names = (k: string) => new Set<string>([...(next[k] ?? []), ...(next.constraints ?? []).filter((c: J) => c.type === k)].map((c: J) => c.name));
  const ik = names('ik'), tc = names('transform'), ph = names('physics'), pa = names('path'), sl = names('slider');
  const meshLen = new Map<string, number>();
  const atts = new Set<string>();
  for (const s of next.skins ?? []) for (const [slot, list] of Object.entries(s.attachments ?? {})) {
    for (const [n, att] of Object.entries(list as J)) {
      atts.add(`${s.name}/${slot}/${n}`);
      if ((att as J).type === 'mesh') meshLen.set(`${slot}/${n}`, (att as J).vertices.length);
    }
  }
  const oldLen = new Map<string, number>();
  for (const s of old.skins ?? []) for (const [slot, atts] of Object.entries(s.attachments ?? {})) {
    for (const [n, att] of Object.entries(atts as J)) if ((att as J).type === 'mesh') oldLen.set(`${slot}/${n}`, (att as J).vertices.length);
  }
  const filter = (obj: J | undefined, ok: Set<string>, what: string, anim: string) => {
    if (!obj) return obj;
    for (const k of Object.keys(obj)) if (!ok.has(k) && !(what === 'physics' && k === '')) { delete obj[k]; warnings.push(`${anim}: dropped ${what} ${k} (gone from the rig)`); }
    return obj;
  };
  const anims: J = {};
  for (const [name, a] of Object.entries((old.animations ?? {}) as J)) {
    const c = structuredClone(a);
    filter(c.bones, bones, 'bone', name);
    filter(c.slots, slots, 'slot', name);
    filter(c.ik, ik, 'ik', name);
    filter(c.transform, tc, 'transform', name);
    filter(c.physics, ph, 'physics', name);
    filter(c.path, pa, 'path', name);
    filter(c.slider, sl, 'slider', name);
    for (const [skin, slotsJ] of Object.entries((c.attachments ?? {}) as J)) {
      for (const [slot, list] of Object.entries(slotsJ as J)) {
        for (const [att, tls] of Object.entries(list as J)) {
          const key = `${slot}/${att}`;
          if (!atts.has(`${skin}/${key}`)) { delete (list as J)[att]; warnings.push(`${name}: dropped keys on ${skin}/${key} (gone from the rig)`); continue; }
          if (tls.deform && meshLen.get(key) !== oldLen.get(key)) { delete tls.deform; warnings.push(`${name}: dropped deform keys on ${key} (mesh rebuilt)`); }
          if (!Object.keys(tls).length) delete (list as J)[att];
        }
        if (!Object.keys(list as J).length) delete (slotsJ as J)[slot];
      }
      if (!Object.keys(slotsJ as J).length) delete c.attachments[skin];
    }
    if (c.drawOrder) for (const f of c.drawOrder) if (f.offsets?.some((o: J) => !slots.has(o.slot))) { delete c.drawOrder; warnings.push(`${name}: dropped draw order keys`); break; }
    if (c.events) {
      next.events = { ...(old.events ?? {}), ...(next.events ?? {}) };
    }
    anims[name] = c;
  }
  next.animations = { ...anims, ...(next.animations ?? {}) };
  const oldMeta = old.skeleton?.kineto ?? {}, meta = ((next.skeleton ??= {}).kineto ??= {});
  for (const k of ['generated', 'loops']) {
    const kept = Object.fromEntries(Object.entries((oldMeta[k] ?? {}) as J).filter(([n]) => n in anims));
    if (Object.keys(kept).length) meta[k] = { ...kept, ...(meta[k] ?? {}) };
  }
  if (!Object.keys(next.events ?? {}).length) delete next.events;
  return { count: Object.keys(anims).length, warnings };
}
