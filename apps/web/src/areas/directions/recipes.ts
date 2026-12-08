import type { Brought } from "@/generated/Brought";
import type { DirectionState } from "@/generated/DirectionState";
import type { RecipeState } from "@/generated/RecipeState";

/** Efforts in order, as the user sees them. */
export const EFFORTS = [
  { value: "light", label: "Light" },
  { value: "solid", label: "Solid" },
  { value: "showpiece", label: "Showpiece" },
] as const;

export function effortLabel(effort: string): string {
  return EFFORTS.find((e) => e.value === effort.trim().toLowerCase())?.label ?? effort.trim();
}

/** Moments made from an older version of the recipe. */
export function olderCount(r: RecipeState): number {
  return r.used.filter((u) => u.older).length;
}

/** What needs doing on a recipe, in a few words (the yellow note on its tile), or null. */
export function needs(r: RecipeState): string | null {
  const older = olderCount(r);
  if (older > 0) return `${older} to refresh`;
  const n = r.notBuilt.length;
  if (n > 0) return n === 1 ? "1 step not built" : `${n} steps not built`;
  return null;
}

/** The one button on a recipe's page, as it stands. */
export function buildLabel(r: RecipeState): string | null {
  const n = r.notBuilt.length;
  if (n > 0) return n === 1 ? "Build the missing step" : `Build the ${n} missing steps`;
  const older = olderCount(r);
  if (older > 0) return older === 1 ? "Refresh 1 moment" : `Refresh ${older} moments`;
  return null;
}

/** The directions (not the rules), in the engine's order. */
export function directionCards(state: DirectionState | undefined) {
  return (state?.cards ?? []).filter((c) => !c.rule);
}

const PICTURE = /\.(png|jpe?g|webp|gif)$/i;
export const CLIP = /\.(mp4|webm|mov)$/i;

/** A picture for a recipe's tile: its first example that is a picture file, else its first clip. */
export function recipePicture(r: RecipeState, brought: Brought[]): string | null {
  const files = r.info.recipe.examples
    .filter((e) => e.mark !== "not")
    .map((e) => {
      const id = e.ref.startsWith("brought:") ? e.ref.slice("brought:".length) : null;
      return id ? brought.find((b) => b.id === id)?.file : e.ref.replace(/^file:/, "");
    });
  return files.find((f) => f && PICTURE.test(f)) ?? files.find((f) => f && CLIP.test(f)) ?? null;
}
