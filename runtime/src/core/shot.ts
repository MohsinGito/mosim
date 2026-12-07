/**
 * A Scenario's picture from the game already open in Scene view (doc 29): once it has settled on
 * the Scenario, its frame is shrunk to tile size and sent over the link, so Mosim never starts a
 * second copy of the game just for a picture.
 */

/** The picture's longest side (px): enough for tiles and the loading placeholder. */
export const SHOT_MAX = 480;

/** A PNG data URL of `src` shrunk so its longest side is at most `SHOT_MAX`, or undefined. */
export function shrinkShot(
  src: CanvasImageSource,
  width: number,
  height: number,
): string | undefined {
  if (!width || !height || typeof document === "undefined") return undefined;
  const scale = Math.min(1, SHOT_MAX / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  try {
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch {
    // A canvas tainted by a cross-origin image can't be read; no picture then.
    return undefined;
  }
}
