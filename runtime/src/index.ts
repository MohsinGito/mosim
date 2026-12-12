/**
 * `@mosim/runtime`: the engine-free core (doc 04). Loads `.mosim/content/` content, lays out UI, binds
 * state, resolves moments and sounds, and links to Mosim in dev. Engine adapters live in
 * `@mosim/runtime/phaser`, `/three` and `/dom`; the Vite plugin in `/vite`.
 */

export type { ActorLookup, Merged } from "./core/actorOverrides";
export {
  applyToActorOps,
  isOverridden,
  mergeInstance,
  nodeValue,
  overridable,
  overrideList,
  overrideOps,
  resolveValue,
  revertOps,
  setOverrideOps,
  TRANSFORM_KEYS,
} from "./core/actorOverrides";
export type { SoundPlay } from "./core/audio";
export { SoundEvents } from "./core/audio";
export type { OfferContext, Placement, Product } from "./core/catalog";
export { Catalog } from "./core/catalog";
export type {
  ActionRun,
  ConfigId,
  ConfigValues,
  ScenarioInfo,
  ScenarioOptions,
  WatchOptions,
  WatchValue,
} from "./core/config";
export {
  Config,
  configDeclaration,
  Probes,
  patchInPlace,
  shippedConfig,
  WATCH_HZ,
} from "./core/config";
export type {
  AssetBases,
  Content,
  ContentSlot,
  Design,
  KitFiles,
  KitPart,
  MosimBoot,
  Sheets,
} from "./core/content";
export {
  actorFile,
  applyFile,
  audioUrl,
  classify,
  contentFromFiles,
  DEFAULT_DESIGN,
  emptyContent,
  fileOf,
  imageUrl,
  KIT_PARTS,
  kitFontFiles,
  publicRoot,
  publicUrl,
  sheetFrame,
  sheetsUrl,
} from "./core/content";
export type {
  Amounts,
  Currency,
  EconomyContext,
  EconomyId,
  EconomyKind,
  Progress,
  Unlock,
} from "./core/economy";
export { Curve, Economy, idsDeclaration, parseCsv } from "./core/economy";
export type { SpriteSpec } from "./core/feelArt";
export { artImages, spriteAt, spriteSpec } from "./core/feelArt";
export type { FeelKnobs, NumberStyle } from "./core/feelProfile";
export { DEFAULT_KNOBS, isNeutral, readKnobs, scaleLayer } from "./core/feelProfile";
export type { Json, JsonObject } from "./core/json";
export type { LaidNode, LayoutInput, Measure, Rect, TextFit } from "./core/layout";
export {
  ANCHOR_PRESETS,
  anchorOf,
  computeLayout,
  estimateWidth,
  fitText,
  GLYPH_WIDTH,
  LINE_HEIGHT,
  MAX_REPEAT_ITEMS,
  placeRect,
  resolveBinding,
  resolveVisible,
  spaceOf,
  uiScale,
} from "./core/layout";
export type {
  ApplyLevel,
  CodeChange,
  CodeProps,
  LinkMode,
  LintIssue,
  Mode,
  MomentAt,
  MosimMessage,
  NodeSource,
  RuntimeMessage,
  Tool,
  TreeNode,
} from "./core/link";
export { captureConsole, forwardProbes, Link, readMode } from "./core/link";
export { lintLayout } from "./core/lint";
export { loadRigs, rigsToLoad } from "./core/loadRigs";
export { canvasMeasure, fontStack, readSafeArea } from "./core/measure";
export type { PatchOp } from "./core/patch";
export { applyPatch, getPointer, pointerSegment } from "./core/patch";
export type {
  Applies,
  CodeMap,
  GameObj,
  PropDef,
  PropType,
  SetterRef,
  TypeDef,
} from "./core/props";
export {
  applyProps,
  factoryDef,
  propDef,
  propsSchema,
  readProps,
  TYPES as PROP_TYPES,
  typeDef,
} from "./core/props";
export type { MomentParts, RuntimeOptions } from "./core/runtime";
export { MosimRuntime } from "./core/runtime";
export { expandStates } from "./core/states";
export type { Take, TakeEvent } from "./core/take";
