/**
 * Actors with overrides (doc 25 C2). An actor file is the base; a placed instance
 * (`{ actor: "hero", override: ["pos", "tint"], transform: { pos: [10, 20] }, tint: "gold" }`) keeps
 * only the values it lists in `override`. Reading a property walks instance → actor → nested actor
 * → default. Override names are node keys as content writes them, with `transform` split into
 * `pos`, `rot` and `scale`.
 *
 * An instance without `override` keeps the older behaviour: its transform places the actor and the
 * actor root's own transform stacks inside it.
 *
 * Engine-free: the Phaser and Three adapters build from it, and the inspector shows and edits
 * overrides with it.
 */
import type { Json, JsonObject } from "./json";
import { obj, str } from "./json";
import type { PatchOp } from "./patch";

export const TRANSFORM_KEYS = ["pos", "rot", "scale"] as const;

/** Placement keys: resolved onto the instance's holder, never left on the actor's root. */
const PLACEMENT = ["pos", "rot", "scale", "alpha", "visible"] as const;

/** Keys that are always the instance's own (its identity and slot), never read from the actor. */
const OWN = new Set(["name", "actor", "props", "bind", "layer", "override", "children", "rect"]);

/** Keys an instance can override: placement plus the actor root's look keys. */
export function overridable(key: string): boolean {
  return !OWN.has(key) && key !== "transform" && key !== "type" && key !== "id";
}

function isTransformKey(key: string): boolean {
  return (TRANSFORM_KEYS as readonly string[]).includes(key);
}

/** The instance's `override` list; `undefined` for an instance from before overrides. */
export function overrideList(node: JsonObject): string[] | undefined {
  if (!Array.isArray(node.override)) return undefined;
  return node.override.filter((k): k is string => typeof k === "string");
}

/** A node's own value for an override key (`pos` reads `transform.pos`). */
export function nodeValue(node: JsonObject | undefined, key: string): Json | undefined {
  if (!node) return undefined;
  return isTransformKey(key) ? obj(node.transform)?.[key] : node[key];
}

/** Whether the instance sets `key` itself. */
export function isOverridden(instance: JsonObject, key: string): boolean {
  const list = overrideList(instance);
  if (list) return list.includes(key);
  // Before overrides, a value on the instance was its own.
  return nodeValue(instance, key) !== undefined;
}

/** Finds an actor's root node by ref (`hero`, `kit/button`). */
export type ActorLookup = (ref: string) => JsonObject | undefined;

const MAX_WALK = 16;

/**
 * The value `key` has on an instance: its own when overridden, else the actor root's (walking
 * into nested actors whose root is itself an instance), else `undefined` (the default).
 */
export function resolveValue(
  instance: JsonObject,
  key: string,
  lookup: ActorLookup,
): Json | undefined {
  let node: JsonObject | undefined = instance;
  for (let i = 0; node && i < MAX_WALK; i++) {
    const ref = str(node.actor);
    if (!ref) return nodeValue(node, key);
    if (isOverridden(node, key)) return nodeValue(node, key);
    node = lookup(ref);
  }
  return undefined;
}

export interface Merged {
  /** The instance node with its placement resolved (what its holder shows). */
  outer: JsonObject;
  /** The actor's root without placement, with the instance's look overrides on top. */
  inner: JsonObject;
  /** The look overrides laid on the root (`{ tint: "gold" }`). */
  look: JsonObject;
}

/**
 * Lays an instance (with `override`) over its actor's root. The holder gets the resolved
 * placement; the root keeps its look and children, with the instance's look overrides on top.
 */
export function mergeInstance(instance: JsonObject, root: JsonObject, lookup: ActorLookup): Merged {
  const own = new Set(overrideList(instance) ?? []);
  const transform: JsonObject = {};
  const outer: JsonObject = { ...instance };
  delete outer.transform;
  delete outer.alpha;
  delete outer.visible;
  for (const key of PLACEMENT) {
    const v = own.has(key) ? nodeValue(instance, key) : resolveValue(root, key, lookup);
    if (v === undefined) continue;
    if (isTransformKey(key)) transform[key] = v;
    else outer[key] = v;
  }
  if (Object.keys(transform).length > 0) outer.transform = transform;

  const look: JsonObject = {};
  for (const key of own) {
    if ((PLACEMENT as readonly string[]).includes(key) || !overridable(key)) continue;
    const v = instance[key];
    if (v !== undefined) look[key] = v;
  }
  return { outer, inner: innerNode(root, look), look };
}

/**
 * An actor's root as an instance shows it: no placement (the instance's holder has it), with the
 * instance's look overrides on top.
 */
export function innerNode(root: JsonObject, look: JsonObject): JsonObject {
  const inner: JsonObject = { ...root, ...look };
  delete inner.transform;
  delete inner.alpha;
  delete inner.visible;
  if (str(root.actor)) {
    // A nested instance as root: its placement is already on the outer holder (identity here),
    // and the look overrides pass down.
    const rootOwn = overrideList(root) ?? [];
    inner.override = [...new Set([...rootOwn, ...PLACEMENT, ...Object.keys(look)])];
  }
  return inner;
}

// --- edits ----------------------------------------------------------------------------------

function setValueOps(pointer: string, node: JsonObject, key: string, value: Json): PatchOp[] {
  if (isTransformKey(key)) {
    const tr = { ...(obj(node.transform) ?? {}), [key]: value };
    return [{ op: "add", path: `${pointer}/transform`, value: tr }];
  }
  return [{ op: "add", path: `${pointer}/${key}`, value }];
}

function removeValueOps(pointer: string, node: JsonObject, key: string): PatchOp[] {
  if (isTransformKey(key)) {
    const tr = obj(node.transform);
    if (!tr || tr[key] === undefined) return [];
    const rest = { ...tr };
    delete rest[key];
    return Object.keys(rest).length > 0
      ? [{ op: "add", path: `${pointer}/transform`, value: rest }]
      : [{ op: "remove", path: `${pointer}/transform` }];
  }
  return node[key] === undefined ? [] : [{ op: "remove", path: `${pointer}/${key}` }];
}

/**
 * Ops that make `keys` the instance's own. An instance from before overrides first lists what it
 * already sets, so nothing it had changes meaning.
 */
export function overrideOps(pointer: string, instance: JsonObject, keys: string[]): PatchOp[] {
  const list = overrideList(instance);
  const base =
    list ??
    [...TRANSFORM_KEYS, "alpha", "visible", "tint", "flip"].filter(
      (k) => nodeValue(instance, k) !== undefined,
    );
  const next = [...new Set([...base, ...keys.filter(overridable)])];
  if (list && next.length === list.length) return [];
  return [{ op: "add", path: `${pointer}/override`, value: next }];
}

/** Ops that set an instance's value and mark it overridden (one undo step). */
export function setOverrideOps(
  pointer: string,
  instance: JsonObject,
  key: string,
  value: Json,
): PatchOp[] {
  return [...overrideOps(pointer, instance, [key]), ...setValueOps(pointer, instance, key, value)];
}

/** Ops that revert one property to the actor's value: off the list, and its value removed. */
export function revertOps(pointer: string, instance: JsonObject, key: string): PatchOp[] {
  const list = overrideList(instance) ?? [];
  const next = list.filter((k) => k !== key);
  return [
    ...(next.length !== list.length
      ? [{ op: "add", path: `${pointer}/override`, value: next } as PatchOp]
      : []),
    ...removeValueOps(pointer, instance, key),
  ];
}

/** Ops that write a value into the actor file's root (`/root`). */
export function applyToActorOps(root: JsonObject, key: string, value: Json): PatchOp[] {
  return setValueOps("/root", root, key, value);
}
