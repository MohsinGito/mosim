import type { Bone } from '../../../../engine/core/Bone';
import { Inherit } from '../../../../engine/core/BoneData';
import type { Inherit as DocInherit } from '../../../../engine/doc/data';
import { button, el } from '../../core/dom';
import { setBoneSetup } from '../../model/edits';
import { changedChannels, docAnimation, keyBone, type BoneChannel } from '../../model/keying';
import { copyPose, type LocalPose } from '../../view/manip';
import { type Fields, group, head } from './common';

const INHERIT: DocInherit[] = ['normal', 'onlyTranslation', 'noRotationOrReflection', 'noScale', 'noScaleOrReflection'];

/** Bone transform: edits the setup pose in Setup mode, keys the current pose in Animate mode. */
export function boneInspector(f: Fields, bone: Bone): HTMLElement {
  const app = f.app, p = app.player, setup = p.mode === 'setup';
  const anim = app.doc && !setup ? docAnimation(app.doc.animations, p.anim) : null;
  const canKey = !!anim && !p.preview;
  const src = setup ? bone.data.setupPose : bone.pose;
  const cur = copyPose(src);
  const apply = (ch: BoneChannel, patch: Partial<LocalPose>) => {
    Object.assign(cur, patch);
    if (setup) { setBoneSetup(app.doc, bone.data, cur); return; }
    if (!anim) return;
    keyBone(anim, bone.data.index, cur, bone.data.setupPose, ch, p.snap(p.time));
  };
  const structural = !setup;
  const editable = setup || canKey;
  const o = { structural, step: 0.5 };
  const transform = group(setup ? 'Setup pose' : canKey ? 'Pose (keys at playhead)' : 'Pose',
    f.num('Rotate', cur.rotation, (v) => apply('rotate', { rotation: v }), o),
    f.pair('Translate', cur.x, cur.y, (x, y) => apply('translate', { x, y }), o),
    f.pair('Scale', cur.scaleX, cur.scaleY, (x, y) => apply('scale', { scaleX: x, scaleY: y }), { ...o, step: 0.01 }),
    f.pair('Shear', cur.shearX, cur.shearY, (x, y) => apply('shear', { shearX: x, shearY: y }), o),
  );
  if (!editable) transform.classList.add('readonly');
  const doc = app.doc?.bones[bone.data.index];
  const props = group('Bone',
    f.info('Parent', bone.parent?.data.name ?? '—'),
    setup && doc ? f.num('Length', bone.data.length, (v) => { bone.data.length = v; doc.length = v; }, { step: 0.5 })
      : f.info('Length', bone.data.length.toFixed(1)),
    setup && doc ? f.choice('Inherit', INHERIT, INHERIT[bone.data.setupPose.inherit], (v) => {
      doc.inherit = v as DocInherit;
      bone.data.setupPose.inherit = INHERIT.indexOf(v as DocInherit) as Inherit;
    }, false) : f.info('Inherit', INHERIT[bone.data.setupPose.inherit]),
    f.info('World', `${bone.appliedPose.worldX.toFixed(1)}, ${bone.appliedPose.worldY.toFixed(1)}`),
  );
  const key = canKey ? el('div', { class: 'insp-actions' }, button('Key all changed (K)', () => keyAll(f, bone))) : null;
  return el('div', {}, head('Bone', bone.data.name), transform, key, props);
}

/** Keys every channel of the bone's current pose that differs from setup. */
export function keyAll(f: Fields, bone: Bone) {
  const app = f.app, p = app.player;
  const anim = app.doc ? docAnimation(app.doc.animations, p.anim) : null;
  if (!anim || p.mode !== 'animate' || p.preview) return;
  app.session.checkpoint();
  const channels = changedChannels(bone.pose, bone.data.setupPose);
  for (const ch of channels.length ? channels : (['rotate'] as BoneChannel[])) {
    keyBone(anim, bone.data.index, bone.pose, bone.data.setupPose, ch, p.snap(p.time));
  }
  app.edited(true, 'keys');
}
