/** The dock's job, picked from the ask instead of a Tweak/Create toggle. */
export type DockJob = "tweak" | "create";

const CREATE =
  /\b(create|add|new|build|make (?:a|an|me|another)|generate|design|draft|set up|start)\b/i;

/**
 * `create` when the ask is for something new and nothing is selected (or the section only has a
 * create job); else `tweak`, which changes what exists. A section with neither gets its first job.
 */
export function pickJob(
  text: string,
  { selected, jobs }: { selected: boolean; jobs: readonly string[] },
): string {
  const has = (j: DockJob) => jobs.length === 0 || jobs.includes(j);
  if (!has("tweak") && !has("create")) return jobs[0] ?? "tweak";
  if (!has("tweak")) return "create";
  if (!has("create")) return "tweak";
  return !selected && CREATE.test(text) ? "create" : "tweak";
}

/** Jobs of the animation section (doc 19). */
export type AnimJob =
  | "character"
  | "body"
  | "move"
  | "set"
  | "polish"
  | "tweak"
  | "parts"
  | "looks";

const ANIM_CHARACTER =
  /\b(?:new|make|create|build|design)\b[^.]*\b(?:character|hero(?:ine)?|monster|creature|enemy|boss)\b|\bfrom scratch\b/i;
const ANIM_OUTFIT = /\b(outfits?|costumes?|armou?r|skins?|tint(?:ed|s)?|recolou?r)\b/i;
const ANIM_LOOKS = /\b(look sheet|hand (?:looks|poses)|faces? (?:looks|sheet)|expressions)\b/i;

const ANIM_SET =
  /\b(action set|move ?set|full set|all (?:the |its )?moves|every move|whole set)\b/i;
const ANIM_PARTS =
  /\b(draw|redraw|paint|outfits?|costumes?|armou?r|skins?|layered parts|tint(?:ed|s)?|recolou?r)\b/i;
const ANIM_BODY =
  /\b(fit|re-?fit|body|joints?|rig (?:it|the|this)|stance|dangles?|bendy|weights?)\b/i;
const ANIM_TWEAK =
  /(\d+(?:\.\d+)?\s*(?:s|sec|secs|seconds|frames?|f|fps|%)\b|\b(?:faster|slower|longer|shorter|lasts?|speed|rename)\b)/i;
const ANIM_NEW =
  /\b(new|create|make (?:a|an|me|another)|add (?:a|an) (?:move|attack|skill)|give)\b/i;

/**
 * The animation job for an ask: a whole new character, a whole action set, parts or an outfit or a
 * look sheet (the coding agent asks the art agent to draw them), a body fit, a new move, a number
 * change, or polishing what is selected (the default with a move or range selected).
 */
export function pickAnimJob(
  text: string,
  { move, range }: { move: boolean; range: boolean },
): AnimJob {
  if (!move && !range && ANIM_CHARACTER.test(text) && !ANIM_OUTFIT.test(text)) return "character";
  if (ANIM_SET.test(text)) return "set";
  if (!range && ANIM_LOOKS.test(text)) return "looks";
  if (!range && ANIM_PARTS.test(text)) return "parts";
  if (!range && ANIM_BODY.test(text)) return "body";
  if (ANIM_TWEAK.test(text) && !range) return "tweak";
  if (!move || (!range && ANIM_NEW.test(text))) return "move";
  return "polish";
}

/**
 * Jobs of the art section: the coding agent writes a request, the art agent draws, the coding
 * agent checks and uses it. Only the image's Edit button picks `change` (the art agent straight on
 * the open image, in a new chat).
 */
export type ArtJob = "draw" | "redraw" | "change" | "pack";

const ART_PACK = /\b(pack|trim|resize|atlas|export)\b/i;

/** `redraw` changes the selected request's image; `pack` trims and copies; else `draw`. */
export function pickArtJob(text: string, { selected }: { selected: boolean }): ArtJob {
  if (ART_PACK.test(text)) return "pack";
  return selected && !CREATE.test(text) ? "redraw" : "draw";
}
