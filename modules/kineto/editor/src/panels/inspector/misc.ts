import type { EventData } from '../../../../engine/core/animation/EventData';
import { RegionAttachment } from '../../../../engine/core/attachments/RegionAttachment';
import { MeshAttachment } from '../../../../engine/core/attachments/MeshAttachment';
import type { Attachment } from '../../../../engine/core/attachments/Attachment';
import { el } from '../../core/dom';
import { attachmentType } from '../../model/skins';
import { type Fields, group, head } from './common';
import { skinsSection } from './skins';

export function skeletonInspector(f: Fields): HTMLElement {
  const app = f.app, d = app.data, sk = app.skeleton;
  return el('div', {}, head('Skeleton', app.session.name, app.session.viewOnly ? 'view only' : undefined),
    group('Info',
      f.info('Version', d.version ?? '—'),
      f.info('Size', `${d.width.toFixed(0)} × ${d.height.toFixed(0)}`),
      f.info('Bones', String(d.bones.length)),
      f.info('Slots', String(d.slots.length)),
      f.info('Constraints', String(d.constraints.length)),
      f.info('Animations', String(d.animations.length))),
    group('World (preview only)',
      f.pair('Wind', sk.windX, sk.windY, (x, y) => { sk.windX = x; sk.windY = y; }),
      f.pair('Gravity', sk.gravityX, sk.gravityY, (x, y) => { sk.gravityX = x; sk.gravityY = y; }),
      f.pair('Scale', sk.scaleX, sk.scaleY, (x, y) => { sk.scaleX = x; sk.scaleY = y; }, { step: 0.01 })),
    skinsSection(app));
}

export function eventInspector(f: Fields, e: EventData): HTMLElement {
  const d = f.app.doc?.events.find((x) => x.name === e.name);
  const sp = e.setupPose;
  const rows = d
    ? [f.num('Int', d.int, (v) => { d.int = Math.round(v); }, { structural: true, step: 1, digits: 0 }),
      f.num('Float', d.float, (v) => { d.float = v; }, { structural: true }),
      f.info('String', d.string || '—'), f.info('Audio', d.audio || '—')]
    : [f.info('Int', String(sp.intValue)), f.info('Float', String(sp.floatValue)), f.info('String', sp.stringValue || '—')];
  return el('div', {}, head('Event', e.name), group('Defaults', ...rows));
}

export function attachmentInspector(f: Fields, slotName: string, name: string, a: Attachment | null): HTMLElement {
  if (!a) return head('Attachment', name);
  const rows = [f.info('Slot', slotName), f.info('Type', attachmentType(a))];
  if (a instanceof RegionAttachment) {
    rows.push(f.info('Size', `${a.width.toFixed(0)} × ${a.height.toFixed(0)}`),
      f.info('Offset', `${a.x.toFixed(1)}, ${a.y.toFixed(1)}`), f.info('Rotation', a.rotation.toFixed(1)),
      f.info('Scale', `${a.scaleX.toFixed(2)}, ${a.scaleY.toFixed(2)}`));
  } else if (a instanceof MeshAttachment) {
    rows.push(f.info('Vertices', String(a.worldVerticesLength / 2)), f.info('Triangles', String(a.triangles.length / 3)),
      f.info('Weighted', a.bones ? 'yes' : 'no'), f.info('Size', `${a.width.toFixed(0)} × ${a.height.toFixed(0)}`));
  }
  return el('div', {}, head('Attachment', name), group('Attachment', ...rows));
}
