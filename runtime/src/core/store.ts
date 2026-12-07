/**
 * The content a running game reads, kept current in place: files replaced or patched while it
 * runs (a hand edit, a save, undo) reach whatever was built from them through `onChange`. Engine
 * free. The content loader a game owns (doc 30) uses it as is; `MosimRuntime` adds the rest of a
 * runtime game on top.
 */
import type { Content } from "./content";
import { applyFile, fileJson, fileOf } from "./content";
import { didYouMean } from "./ids";
import type { Json, JsonObject } from "./json";
import type { LaidNode } from "./layout";
import { layoutBinds } from "./layout";
import type { PatchOp } from "./patch";
import { applyPatch } from "./patch";

/** How the page was opened, as far as building content cares. */
export interface StoreMode {
  /** `scene`, `actor` or `layout` on an editor stage; anything else is the game itself. */
  mode: string;
  /** Emulated safe area (CSS px: top, right, bottom, left). */
  safe?: [number, number, number, number];
}

export interface StoreOptions {
  /** Dev builds warn about missing refs; production stays quiet. */
  dev?: boolean;
  mode?: StoreMode;
  /** What warnings are prefixed with in the console. */
  tag?: string;
}

/** Dev only, on `window`: `{ file, json }` replaces a content file (`json: null` removes it). */
export const FILE_EVENT = "content:file";
/**
 * Dev only, on `window`: `{ kind, id, file, object }` for each thing a game's content loader
 * builds, and again each time a screen is laid out.
 */
export const BUILT_EVENT = "content:built";

export type ChangeListener = (changed: string[]) => void;

/**
 * A problem only the running game sees: data code didn't pass, a tap handler on a missing node,
 * a feel target that isn't there. `code` is stable (`data.missing`); `file` is the content file.
 */
export interface RuntimeIssue {
  code: string;
  message: string;
  ref?: string;
  node?: string;
  file?: string;
}

export type IssueDetail = Omit<RuntimeIssue, "message">;
/** `null`: earlier issues were forgotten (content changed); they come again if they recur. */
export type IssueListener = (issue: RuntimeIssue | null) => void;

/** Most issues kept for a listener that arrives late. */
const MAX_ISSUES = 100;

export function isDev(): boolean {
  try {
    return import.meta.env?.DEV === true;
  } catch {
    return false;
  }
}

export class ContentStore {
  content: Content;
  readonly dev: boolean;
  readonly mode: StoreMode;
  private readonly tag: string;
  private listeners = new Set<ChangeListener>();
  private warned = new Set<string>();
  private issued: RuntimeIssue[] = [];
  private issueListeners = new Set<IssueListener>();
  /** Files the editor is dragging: reloads from disk wait until it lets go. */
  private held = new Set<string>();

  constructor(content: Content, options: StoreOptions = {}) {
    this.content = content;
    this.dev = options.dev ?? isDev();
    this.mode = options.mode ?? { mode: "off" };
    this.tag = options.tag ?? "content";
  }

  /** Logs once per message, in dev only, and keeps it as an issue for whoever listens. */
  warn(message: string, detail: IssueDetail = { code: "runtime" }): void {
    if (!this.dev || this.warned.has(message)) return;
    this.warned.add(message);
    console.warn(`[${this.tag}] ${message}`);
    const issue: RuntimeIssue = { ...detail, message };
    if (this.issued.length < MAX_ISSUES) this.issued.push(issue);
    for (const fn of this.issueListeners) fn(issue);
  }

  /** The issues so far. */
  issues(): RuntimeIssue[] {
    return this.issued.slice();
  }

  /** Calls `fn` with every issue so far, then each new one; `null` means start over. */
  onIssue(fn: IssueListener): () => void {
    for (const issue of this.issued) fn(issue);
    this.issueListeners.add(fn);
    return () => this.issueListeners.delete(fn);
  }

  /**
   * Forgets what was reported, so problems that remain are reported again as they recur and
   * fixed ones drop off. Called when content changes on disk.
   */
  resetIssues(): void {
    this.warned.clear();
    this.issued = [];
    for (const fn of this.issueListeners) fn(null);
  }

  /** Warns for nodes whose bindings got no data (they show `@key`, an empty list, no image). */
  reportUnbound(layoutId: string, nodes: readonly LaidNode[]): void {
    if (!this.dev) return;
    for (const n of nodes) {
      for (const key of n.unbound ?? []) {
        this.warn(
          `screen "${layoutId}": ${n.trail} binds @${key}, but the data has no "${key}" (pass it when opening or with set, or fix the binding)`,
          {
            code: "data.missing",
            ref: `ui:${layoutId}`,
            node: n.trail,
            file: fileOf(this.content, "layout", layoutId),
          },
        );
      }
    }
  }

  /** Warns when code listens to a `bind` the layout (or the actors it uses) doesn't have. */
  checkBind(layoutId: string, bind: string): void {
    if (!this.dev) return;
    const layout = this.content.layouts[layoutId];
    if (!layout || layoutBinds(layout, this.content.components).has(bind)) return;
    this.warn(
      `screen "${layoutId}" has no node with bind "${bind}", so on("${bind}") never fires`,
      {
        code: "bind.unknown",
        ref: `ui:${layoutId}`,
        node: bind,
        file: fileOf(this.content, "layout", layoutId),
      },
    );
  }

  /** A layout file, warning in dev when it doesn't exist. */
  layout(id: string): JsonObject | undefined {
    const l = this.content.layouts[id];
    if (!l) {
      this.warn(
        `no screen "${id}" (${fileOf(this.content, "layout", id)})${didYouMean(id, Object.keys(this.content.layouts))}`,
        { code: "layout.missing", ref: `ui:${id}` },
      );
    }
    return l;
  }

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Holds (or releases) a file: while held, `reload` skips it so a save can't undo a drag. */
  hold(file: string, on: boolean): void {
    if (on) this.held.add(file);
    else this.held.delete(file);
  }

  /** Replaces files by path (`null` removes) and tells whatever was built from them. */
  reload(files: Record<string, Json | null>, options: { force?: boolean } = {}): void {
    const changed: string[] = [];
    for (const [rel, json] of Object.entries(files)) {
      if (!options.force && this.held.has(rel)) continue;
      if (applyFile(this.content, rel, json ?? undefined)) changed.push(rel);
    }
    if (changed.length === 0) return;
    this.applied(changed);
    for (const l of this.listeners) l(changed);
  }

  /** Runs after files changed and before listeners hear of it. */
  protected applied(_changed: string[]): void {}

  /** Applies a live edit to one file in memory (the file on disk is written by the editor). */
  patch(file: string, ops: PatchOp[], options: { force?: boolean } = {}): void {
    const current = this.fileJson(file);
    if (current === undefined) {
      this.warn(`patch for unknown file ${file}`);
      return;
    }
    try {
      this.reload({ [file]: applyPatch(current, ops) }, options);
    } catch (err) {
      this.warn(`patch failed on ${file}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** The current JSON of a content file. */
  fileJson(rel: string): Json | undefined {
    return fileJson(this.content, rel);
  }
}
