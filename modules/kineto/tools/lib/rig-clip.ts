import type { ClippingAttachment } from '../../engine/doc/data';
import { outline, type Pt } from './contour';
import type { RGBA } from './image';
import type { RigCtx } from './rig-bones';
import type { SlotSpec } from './rigspec-advanced';

/** Clipping is CPU work per clipped triangle and per mask edge, so masks stay small. */
const MAX_POINTS = 16;

/** Clipping attachment on the slot's bone: the mask part's outline, or the given polygon (canvas px). */
export function buildClip(ctx: RigCtx, slot: SlotSpec, endSlot: number, img: RGBA | null): ClippingAttachment {
  const clip = slot.clip!;
  const poly: Pt[] = clip.polygon ?? maskOutline(img!, clip.points ?? MAX_POINTS);
  const wb = ctx.world.get(slot.bone)!;
  const world = poly.map((p) => ctx.toLocal(wb, ctx.toWorld(p as [number, number])));
  return {
    type: 'clipping', name: slot.name ?? slot.part!, end: endSlot, vertices: world.flat(), weighted: false, color: [0.81, 0.23, 0.23, 1],
    extra: clip.inverse ? { inverse: true } : undefined,
  };
}

function maskOutline(img: RGBA, maxPoints: number): Pt[] {
  let eps = 1.5, poly = outline(img, eps);
  while (poly.length > maxPoints && eps < Math.max(img.width, img.height)) poly = outline(img, (eps *= 1.6));
  return poly;
}
