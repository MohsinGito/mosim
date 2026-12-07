/**
 * `@mosim/runtime/rig`: the clean-room rig core (doc 19). Pose, reaches (IK), follows, dangles,
 * moves on tracks, outfits, draw lists, a WebGL renderer, atlases and the Spine JSON importer.
 */

export { type ApplyOptions, applyClip, eventsBetween, jointsOf, type Mixing } from "./apply";
export type { Atlas, AtlasPage, Region } from "./atlas";
export { imageRegion, originalUV, parseAtlas, regionUV } from "./atlas";
export type {
  BodyDangle,
  BodyFile,
  BodyJoint,
  BodyMesh,
  BodyOutfit,
  BodyPiece,
  BuiltBody,
  DanglePreset,
  DangleSettings,
  JointChange,
  LookFamily,
  Template,
  TemplateHandle,
  TemplateId,
} from "./body";
export {
  allJoints,
  bodyImages,
  buildBody,
  DANGLE_PRESETS,
  dangleJointNames,
  resample,
  TINT_SUFFIX,
} from "./body";
export type { FitIssue } from "./check";
export { fitIssues, foldShare } from "./check";
export { type ConvertOptions, cleanName, moveKind, RigConverter, thinKeys } from "./convert";
export { bezierAt, keyAt, sample, sample1, stepAt } from "./curve";
export type { DrawCommand, DrawItem, DrawOptions, ResolveRegion } from "./draw";
export { drawBounds, drawList, drawPiece, lookVertices } from "./draw";
export { applyEffect, type Effect, effectOf } from "./effects";
export type { Pt } from "./geom";
export { opaqueBox } from "./geom";
export {
  boxesAt,
  boxesCrossed,
  boxesOverlap,
  type HitBox,
  hitBoxes,
  pointAt,
  polygonContains,
  polygonCrossed,
  polygonsOverlap,
} from "./hit";
export type { CurveChannel, CurveKey, CurveSet, KeyKind } from "./keys";
export {
  atFrame,
  CURVE_CHANNELS,
  colorHex,
  countKeys,
  hexColor,
  inSlope,
  keyValue,
  kindOf,
  outSlope,
  slopesOf,
  sortKeys,
  withKind,
} from "./keys";
export type { MoveMeasure } from "./measure";
export { GAP_LABELS, measureClip, measureMove, movedJoints } from "./measure";
export * from "./model";
export type {
  BakedMove,
  BakeOptions,
  Beat,
  ColorKey,
  Feel,
  LookKey,
  MoveFile,
  MoveKind,
  MoveLayer,
  OrderKey,
  PoseFile,
  PoseRole,
  Spacing,
  TimedPose,
} from "./move";
export {
  anchored,
  bakeMove,
  colorDark,
  colorHeld,
  colorKey,
  ease,
  feelTiming,
  fineValue,
  goalsOf,
  mirrorPose,
  orderFor,
  ROLES,
  retimePose,
  SPACING_CURVES,
  scaleMove,
  spaced,
  timeOfFrame,
} from "./move";
export type { OutfitIssue, OutfitResult, PartsGuide } from "./outfit";
export { looksUsed, outfitFromParts, outfitIssues, partsGuide } from "./outfit";
export type { PlayerEvent, PlayOptions } from "./player";
export { DEFAULT_MIX, RigPlayer } from "./player";
export type { Zlib } from "./png";
export { decodePng, encodePng } from "./png";
export type { DangleMode } from "./pose";
export { Rig, wrapDeg } from "./pose";
export { type Profile, type ProfileAction, type ProfileTargets, profileIssues } from "./profile";
export type { Bitmap, RasterOptions } from "./raster";
export { blank, line, paste, rasterize, straight } from "./raster";
export { compileRule, type LookRule, MIN_HOLD, ruleLooks, steady } from "./rules";
export type { Picture, SheetCell, SheetOptions } from "./sheet";
export { contactSheet, framePictures, imageBoxRegion, posePicture } from "./sheet";
export type { ShippedKeys, ShippedMove, ShippedRig } from "./shipped";
export { ATLAS_PAGE, loadShippedRig, RIG_FORMAT, reduceKeys, shipClip, shipRig } from "./shipped";
export { type SkillRow, type SkillTable, skillMove, skillMoves } from "./skills";
export type { Goal, Goals, Handle, PoseState } from "./solve";
export { GAZE, Poser, scaleGoals } from "./solve";
export { fromSpineJson, isSpine3, parseColor, reorder, supportSkins } from "./spine-json";
export type {
  AnimIssue,
  BakeResult,
  Character,
  CharacterInput,
  LintFacts,
  MoveFacts,
  RenderMode,
  RenderResult,
} from "./tool";
export {
  bakeCharacter,
  characterPartsGuide,
  findMove,
  lintFacts,
  loadCharacter,
  measureReference,
  renderMove,
  renderPose,
} from "./tool";
export {
  type KeypointFrame,
  type KeypointTrack,
  moveFromKeypoints,
  type TrackOptions,
  type TrackResult,
} from "./track";
export type { RenderOptions, View } from "./webgl";
export { RigRenderer } from "./webgl";
export type { Brush, PaintMode } from "./weights";
export { brushVertices, meshJoints, paintWeights, weightOf } from "./weights";
export { drawXray, XRAY_COLORS, type XrayLine, type XrayOptions, xrayList } from "./xray";
