import { useEffect, useState } from "react";
import { rpc } from "@/data/core";
import type { ConfigFile } from "@/generated/ConfigFile";
import type { Knob } from "@/generated/Knob";
import { refOfFile, type Session, targetOf } from "../link";
import { isCell, knobsForReads } from "./model";

/** What Configs shows knobs for: the actor, scene or screen open, or an object in the game. */
export interface Scope {
  /** Stable key: the content ref or the code site. */
  key: string;
  label: string;
  kind: "actor" | "scene" | "screen" | "object";
  /** The content file (`actors/player.actor.json`), for actors, scenes and screens. */
  file?: string;
  /** The code site that builds a code-made object. */
  code?: string;
  /** The content id, matched against config file ids (`actor:player` ↔ `config/player.json`). */
  id?: string;
}

const KIND: Record<string, Scope["kind"]> = { actor: "actor", scene: "scene", layout: "screen" };

export function scopeOfRef(ref: string | undefined, title?: string): Scope | undefined {
  const t = targetOf(ref);
  if (!t || !ref || t.mode === "scenario") return undefined;
  return { key: ref, label: title ?? t.id, kind: KIND[t.mode] ?? "scene", file: t.file, id: t.id };
}

/**
 * The scope while Play shows something: the selected object's own actor (or the code that makes
 * it), else what's open in the Scene view, else the scene the game is running.
 */
export function pickScope({
  showScene,
  ref,
  title,
  session,
  selected,
}: {
  showScene: boolean;
  ref: string | undefined;
  title: string | undefined;
  session: Session | undefined;
  selected: string | null;
}): Scope | undefined {
  const node = session?.tree.find((n) => n.id === selected);
  const source = node?.source as { file?: string; code?: string } | undefined;
  if (node && source?.file && !showScene) {
    const s = scopeOfRef(refOfFile(source.file), node.name);
    if (s) return s;
  }
  if (node && source?.code && !source.file)
    return { key: `code:${source.code}`, label: node.name, kind: "object", code: source.code };
  if (showScene) return scopeOfRef(ref, title);
  const running = session?.status?.scene;
  return running ? scopeOfRef(`scene:${running}`, running) : scopeOfRef(ref, title);
}

/**
 * The knobs a scope reads: what the code that builds it reads (`config.knobsFor`), and the
 * config file named like it. `null` while asking.
 */
export function useScopeKnobs(
  projectId: string | null,
  scope: Scope | undefined,
  files: readonly ConfigFile[],
): Knob[] | null {
  const [reads, setReads] = useState<{ key: string; reads: string[] } | null>(null);
  const key = scope?.key;
  const file = scope?.file;
  const code = scope?.code;
  // Asked again when knobs come or go (an agent made one), not on every value change.
  const shape = files.map((f) => `${f.id}:${f.knobs.length}`).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `shape` re-asks when knobs change
  useEffect(() => {
    if (!projectId || !key) return;
    let live = true;
    rpc("config.knobsFor", {
      project: projectId,
      ...(file ? { file } : {}),
      ...(code ? { code } : {}),
    })
      .then((res) => live && setReads({ key, reads: res.reads }))
      .catch(() => live && setReads({ key, reads: [] }));
    return () => {
      live = false;
    };
  }, [projectId, key, file, code, shape]);
  if (!scope) return [];
  if (reads?.key !== scope.key) return null;
  const named = scope.id ? files.filter((f) => f.id === scope.id).map((f) => f.id) : [];
  return knobsForReads(files, [...reads.reads, ...named]).filter((k) => !isCell(k));
}

/** The files cut down to the knobs in scope (presets stay: they belong to the file). */
export function scopedFiles(files: readonly ConfigFile[], knobs: readonly Knob[]): ConfigFile[] {
  return files
    .map((f) => ({ ...f, knobs: f.knobs.filter((k) => knobs.includes(k)) }))
    .filter((f) => f.knobs.length > 0);
}
