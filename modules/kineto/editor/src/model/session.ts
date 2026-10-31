import { MeshAttachment } from '../../../engine/core/attachments/MeshAttachment';
import { RegionAttachment } from '../../../engine/core/attachments/RegionAttachment';
import { Physics } from '../../../engine/core/Physics';
import { Skeleton } from '../../../engine/core/Skeleton';
import type { SkeletonData } from '../../../engine/core/SkeletonData';
import { Skin } from '../../../engine/core/Skin';
import type { TextureAtlas } from '../../../engine/core/TextureAtlas';
import type { SkeletonData as DocData } from '../../../engine/doc/data';
import { readSkeleton } from '../../../engine/doc/read';
import { writeSkeleton } from '../../../engine/doc/write';
import { docToRuntime, loadSkeletonData } from '../../../engine/runtime';
import { History } from '../core/history';
import type { Assets } from '../load/source';

/**
 * The open skeleton: the editable doc model (null when view-only) and the runtime data/skeleton built from it.
 * Edits change the doc; structural ones mark the runtime stale and `rebuild` remakes it once per frame.
 */
export class Session {
  doc: DocData | null = null;
  /** Why the file opened view-only, or null when editable. */
  readonly viewOnly: string | null;
  data!: SkeletonData;
  skeleton!: Skeleton;
  /** Active skins by name; several are combined into one runtime skin. */
  skins: string[] = [];
  dirty = false;
  stale = false;
  readonly history = new History();
  readonly atlas: TextureAtlas;

  constructor(readonly assets: Assets) {
    this.atlas = assets.atlas;
    let reason: string | null = null;
    if (assets.file instanceof Uint8Array) reason = 'Binary .skel';
    else {
      try {
        this.doc = readSkeleton(assets.file as Record<string, unknown>, assets.source.name);
        this.data = docToRuntime(this.doc, this.atlas);
      } catch (e) {
        this.doc = null;
        reason = `Not editable: ${(e as Error).message}`;
      }
    }
    this.viewOnly = reason;
    if (!this.doc) this.data = loadSkeletonData(assets.file, this.atlas);
    this.skeleton = this.makeSkeleton(null);
    if (!this.showsSetupAttachments()) {
      const biggest = [...this.data.skins].sort((a, b) => b.getAttachments().length - a.getAttachments().length)[0];
      if (biggest) this.setSkins([biggest.name]);
    }
  }

  get name() { return this.assets.source.name; }

  /** True when the setup pose draws something without picking a skin. */
  private showsSetupAttachments() {
    return this.skeleton.slots.some((s) => {
      const a = s.pose.attachment;
      return a instanceof RegionAttachment || a instanceof MeshAttachment;
    });
  }
  get editable() { return this.doc !== null; }

  private makeSkeleton(prev: Skeleton | null) {
    const sk = new Skeleton(this.data);
    if (prev) {
      sk.x = prev.x; sk.y = prev.y; sk.scaleX = prev.scaleX; sk.scaleY = prev.scaleY;
      sk.color.setFromColor(prev.color);
    }
    this.skeleton = sk;
    this.applySkins();
    sk.setupPose();
    sk.updateWorldTransform(Physics.none);
    return sk;
  }

  setSkins(names: string[]) {
    this.skins = names.filter((n) => this.data.findSkin(n));
    this.applySkins();
    this.skeleton.setupPoseSlots();
  }

  private applySkins() {
    const found = this.skins.map((n) => this.data.findSkin(n)).filter((s): s is Skin => !!s);
    if (found.length <= 1) { this.skeleton.setSkin(found[0] ?? null); return; }
    const combined = new Skin(found.map((s) => s.name).join('+'));
    for (const s of found) combined.addSkin(s);
    this.skeleton.setSkin(combined);
  }

  serialize() { return this.doc ? JSON.stringify(writeSkeleton(this.doc)) : ''; }

  /** Call before an edit so it can be undone. */
  checkpoint() { if (this.doc) this.history.push(this.serialize()); }

  /** Marks the doc changed; `structural` means the runtime must be rebuilt from it. */
  touch(structural: boolean) {
    this.dirty = true;
    if (structural) this.stale = true;
  }

  /** Rebuilds runtime data from the doc when stale. Returns true when it did. */
  rebuild(): boolean {
    if (!this.stale || !this.doc) return false;
    this.stale = false;
    this.data = docToRuntime(this.doc, this.atlas);
    this.makeSkeleton(this.skeleton);
    return true;
  }

  private restore(snapshot: string) {
    this.doc = readSkeleton(JSON.parse(snapshot), this.name);
    this.dirty = true;
    this.stale = true;
  }

  undo() { const s = this.history.undo(this.serialize()); if (s) this.restore(s); return !!s; }
  redo() { const s = this.history.redo(this.serialize()); if (s) this.restore(s); return !!s; }
}
