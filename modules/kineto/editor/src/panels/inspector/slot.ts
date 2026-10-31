import { Color } from '../../../../engine/core/Color';
import type { Slot } from '../../../../engine/core/Slot';
import { BlendMode } from '../../../../engine/core/SlotData';
import type { BlendMode as DocBlend } from '../../../../engine/doc/data';
import { el } from '../../core/dom';
import type { RGBA } from '../../core/fields';
import { docAnimation } from '../../model/keying';
import { setAttachmentKey, setCurveKey } from '../../model/keys';
import { slotAttachments } from '../../model/skins';
import { type Fields, group, head } from './common';

const BLENDS: DocBlend[] = ['normal', 'additive', 'multiply', 'screen'];
const NONE = '(none)';
const rgba = (c: Color): RGBA => [c.r, c.g, c.b, c.a];

/** Slot colour, dark colour, blend and attachment. Setup edits the setup pose; Animate keys colour/attachment. */
export function slotInspector(f: Fields, slot: Slot): HTMLElement {
  const app = f.app, p = app.player, setup = p.mode === 'setup', i = slot.data.index;
  const doc = app.doc?.slots[i] ?? null;
  const anim = app.doc && !setup && !p.preview ? docAnimation(app.doc.animations, p.anim) : null;
  const sp = slot.data.setupPose;
  const names = [NONE, ...slotAttachments(app.skeleton, i).map((a) => a.name)];
  const current = setup ? slot.data.attachmentName : slot.pose.attachment ? attachmentName(app, slot) : null;
  const rows: (HTMLElement | null)[] = [];
  if (setup) {
    rows.push(f.color('Color', rgba(sp.color), (c) => {
      sp.color.set(c[0], c[1], c[2], c[3]);
      if (doc) doc.color = [...c];
    }));
    if (sp.darkColor) {
      const dark = sp.darkColor;
      rows.push(f.color('Dark color', rgba(dark), (c) => {
        dark.set(c[0], c[1], c[2], 1);
        if (doc) doc.dark = [c[0], c[1], c[2], 1];
      }));
    }
    rows.push(f.choice('Attachment', names, current ?? NONE, (v) => {
      const name = v === NONE ? null : v;
      slot.data.attachmentName = name;
      if (doc) doc.attachment = name;
      app.skeleton.setupPoseSlots();
    }, false));
    rows.push(f.choice('Blend', BLENDS, BLENDS[slot.data.blendMode], (v) => {
      slot.data.blendMode = BLENDS.indexOf(v as DocBlend) as BlendMode;
      if (doc) doc.blend = v as DocBlend;
    }, false));
  } else {
    const t = p.snap(p.time);
    rows.push(f.color('Color', rgba(slot.pose.color), (c) => {
      if (anim) setCurveKey(anim, 'rgba', i, [...c], t);
    }, true));
    rows.push(f.choice('Attachment', names, current ?? NONE, (v) => {
      if (anim) setAttachmentKey(anim, i, v === NONE ? null : v, t);
    }, true));
    rows.push(f.info('Blend', BLENDS[slot.data.blendMode]));
  }
  const g = group(setup ? 'Setup' : anim ? 'Current (keys at playhead)' : 'Current', ...rows);
  if (!setup && !anim) g.classList.add('readonly');
  return el('div', {}, head('Slot', slot.data.name), g,
    group('Slot', f.info('Bone', slot.bone.data.name), f.info('Draw order', String(app.skeleton.drawOrder.appliedPose.indexOf(slot)))));
}

function attachmentName(app: Fields['app'], slot: Slot) {
  const a = slot.pose.attachment;
  return slotAttachments(app.skeleton, slot.data.index).find((e) => e.attachment === a)?.name ?? a?.name ?? null;
}
