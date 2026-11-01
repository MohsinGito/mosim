import { panZoom } from '../../../../../ui/src/lib/panzoom';
import { listen } from '../core/host';
import type { Bone } from '../../../engine/core/Bone';
import { IkConstraint } from '../../../engine/core/IkConstraint';
import type { App, Tool } from '../model/app';
import { setBoneSetup } from '../model/edits';
import { docAnimation, keyBone } from '../model/keying';
import type { View2D } from './camera';
import { Manip, writePose } from './manip';
import { pickBone, pickSlot } from './pick';

/** Pointer in world units, shared with examples. */
export interface Pointer { x: number; y: number; down: boolean; inside: boolean }

/** Viewport mouse handling: pan, zoom, pick, and the transform tools. */
export class ViewInput {
  readonly pointer: Pointer = { x: 0, y: 0, down: false, inside: false };
  /** Set by an example that uses left-drag itself. */
  pointerOwned = false;
  spaceHeld = false;
  usedSpace = false;
  private pan: { sx: number; sy: number; x: number; y: number } | null = null;
  private manip: Manip | null = null;

  constructor(private readonly app: App, private readonly view: View2D, private readonly el: HTMLElement) {
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    // Same wheel and pinch as every other canvas in Klin; drag panning stays below, tied to the tools.
    panZoom(el, {
      zoomAt: (x, y, f) => view.zoomAt(x, y, f),
      panBy: (dx, dy) => { view.x -= dx / view.zoom; view.y += dy / view.zoom; },
    });
    el.addEventListener('mousedown', (e) => this.down(e));
    el.addEventListener('mouseenter', () => { this.pointer.inside = true; });
    el.addEventListener('mouseleave', () => { this.pointer.inside = false; });
    listen(window, 'mousemove', (e) => this.move(e));
    listen(window, 'mouseup', () => this.up());
  }

  get dragging() { return this.manip !== null; }

  private local(e: MouseEvent): [number, number] {
    const r = this.el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private down(e: MouseEvent) {
    const [sx, sy] = this.local(e);
    if (e.button === 1 || e.button === 2 || this.spaceHeld) {
      this.pan = { sx, sy, x: this.view.x, y: this.view.y };
      if (this.spaceHeld) this.usedSpace = true;
      return;
    }
    if (e.button !== 0) return;
    this.pointer.down = true;
    if (this.pointerOwned) return;
    const app = this.app, sk = app.skeleton;
    const [wx, wy] = this.view.toWorld(sx, sy);
    const hit = app.debug.bones ? pickBone(sk, this.view, sx, sy) : null;
    const slot = hit ? null : pickSlot(sk, wx, wy);
    if (hit) app.select({ kind: 'bone', name: hit.data.name });
    else if (slot && app.tool === 'pose') app.select({ kind: 'slot', name: slot.data.name });
    else if (slot) app.select({ kind: 'bone', name: slot.bone.data.name });
    const bone = hit ?? slot?.bone ?? (app.tool !== 'pose' ? app.selectedBone() : null);
    if (!bone) { app.select(null); return; }
    this.begin(bone, wx, wy);
  }

  private toolFor(bone: Bone): Exclude<Tool, 'pose'> {
    if (this.app.tool !== 'pose') return this.app.tool;
    const ikTarget = this.app.skeleton.constraints.some((c) => c instanceof IkConstraint && c.target === bone);
    return ikTarget || !bone.parent ? 'translate' : 'rotate';
  }

  private begin(bone: Bone, wx: number, wy: number) {
    const app = this.app, p = app.player;
    const setup = p.mode === 'setup';
    if (!setup && (p.preview || !p.animation())) return;
    app.session.checkpoint();
    p.playing = false;
    app.emit('play');
    const from = setup ? bone.data.setupPose : bone.pose;
    this.manip = new Manip(app.skeleton, bone, this.toolFor(bone), app.axes, from, wx, wy);
    if (!setup) {
      const m = this.manip;
      p.override = () => writePose(m.bone.pose, m.pose);
    }
  }

  private move(e: MouseEvent) {
    const [sx, sy] = this.local(e);
    if (this.pan) {
      this.view.x = this.pan.x - (sx - this.pan.sx) / this.view.zoom;
      this.view.y = this.pan.y + (sy - this.pan.sy) / this.view.zoom;
      return;
    }
    const [wx, wy] = this.view.toWorld(sx, sy);
    this.pointer.x = wx;
    this.pointer.y = wy;
    const m = this.manip;
    if (!m) return;
    m.update(wx, wy, e.shiftKey);
    if (this.app.player.mode === 'setup') {
      setBoneSetup(this.app.doc, m.bone.data, m.pose);
      this.app.edited(false, 'values');
    }
  }

  private up() {
    this.pan = null;
    this.pointer.down = false;
    const m = this.manip;
    if (!m) return;
    this.manip = null;
    const app = this.app, p = app.player;
    p.override = null;
    if (p.mode === 'setup') return;
    const anim = app.doc ? docAnimation(app.doc.animations, p.anim) : null;
    if (!anim) return;
    writePose(m.bone.pose, m.pose);
    keyBone(anim, m.bone.data.index, m.bone.pose, m.bone.data.setupPose, m.channel, p.snap(p.time));
    app.edited(true, 'keys');
  }
}
