import type { Bone } from '../../../engine/core/Bone';
import type { Timeline } from '../../../engine/doc/data';
import { Emitter } from '../core/emitter';
import { docAnimation } from './keying';
import { defaultDebug, type DebugFlags } from '../view/debug';
import type { Player } from './player';
import type { Session } from './session';

export type SelKind = 'skeleton' | 'bone' | 'slot' | 'attachment' | 'constraint' | 'skin' | 'event' | 'animation';
/** Selected item, by name so it survives runtime rebuilds. `slot` names an attachment's slot. */
export interface Selection { kind: SelKind; name: string; slot?: string }
export interface KeyRef { tl: Timeline; i: number }
export type Tool = 'pose' | 'rotate' | 'translate' | 'scale' | 'shear';
export type Axes = 'local' | 'parent' | 'world';
export type BottomTab = 'dopesheet' | 'graph' | 'tracks' | 'events';
export type Topic =
  | 'structure' | 'selection' | 'time' | 'mode' | 'dirty' | 'view' | 'keys' | 'play' | 'tracks' | 'events' | 'skins'
  | 'tool' | 'tab' | 'example' | 'values';

/** Editor state shared by every panel: session, player, selection, tool, view flags. */
export class App extends Emitter<Topic> {
  sel: Selection | null = null;
  selectedKeys: KeyRef[] = [];
  /** Curve timeline shown in the graph editor. */
  graphTimeline: Timeline | null = null;
  tool: Tool = 'rotate';
  axes: Axes = 'local';
  tab: BottomTab = 'dopesheet';
  /** Which editor layout is showing; the simple one never leaves Animate mode. */
  layout: 'simple' | 'pro' = 'pro';
  readonly debug: DebugFlags = defaultDebug();
  /** Keys an example captures; editor shortcuts skip them. */
  capturedKeys = new Set<string>();

  constructor(readonly session: Session, readonly player: Player) {
    super();
    player.onEvent = () => this.emit('events');
  }

  get skeleton() { return this.session.skeleton; }
  get data() { return this.session.data; }
  get doc() { return this.session.doc; }

  select(sel: Selection | null) {
    this.sel = sel;
    this.emit('selection');
  }

  selectedBone(): Bone | null {
    const s = this.sel;
    if (!s) return null;
    if (s.kind === 'bone') return this.skeleton.findBone(s.name);
    const slot = s.kind === 'slot' ? s.name : s.kind === 'attachment' ? s.slot : null;
    return slot ? this.skeleton.findSlot(slot)?.bone ?? null : null;
  }

  selectedSlotName(): string | null {
    const s = this.sel;
    return s?.kind === 'slot' ? s.name : s?.kind === 'attachment' ? s.slot ?? null : null;
  }

  /** The doc animation the timeline edits, when keys can be edited. */
  docAnim() {
    const p = this.player;
    return this.doc && p.mode === 'animate' && !p.preview ? docAnimation(this.doc.animations, p.anim) : null;
  }

  setMode(mode: Player['mode']) {
    this.player.mode = mode;
    if (mode === 'setup') { this.player.playing = false; this.player.preview = false; }
    this.emit('mode', 'play');
  }

  setTab(tab: BottomTab) {
    this.tab = tab;
    this.player.preview = tab === 'tracks' || this.player.preview && tab === 'events';
    if (this.player.preview && this.player.mode === 'setup') this.player.mode = 'animate';
    this.emit('tab', 'mode');
  }

  /** Records a doc edit. Structural edits rebuild the runtime next frame. */
  edited(structural: boolean, ...topics: Topic[]) {
    const wasDirty = this.session.dirty;
    this.session.touch(structural);
    if (!wasDirty) this.emit('dirty');
    if (topics.length) this.emit(...topics);
  }

  /** Once per frame: rebuild a stale runtime and tell panels. */
  sync() {
    if (!this.session.rebuild()) return;
    this.player.bind();
    this.emit('structure');
  }

  undo() { if (this.session.undo()) this.afterHistory(); }
  redo() { if (this.session.redo()) this.afterHistory(); }

  private afterHistory() {
    this.selectedKeys = [];
    this.graphTimeline = null;
    this.sync();
    this.emit('keys', 'dirty', 'selection');
  }
}
