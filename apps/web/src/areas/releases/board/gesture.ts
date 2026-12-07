/**
 * One pointer gesture (a drag, a resize, a pull, a stroke), done the same way everywhere: the
 * pointer is captured so it never gets lost outside the window, moves are batched to one per
 * frame (with every point the pen made, for drawing), and Escape, a lost window or a cancelled
 * pointer cancel it.
 */

export interface GestureMove {
  /** How far from the start, in screen pixels. */
  dx: number;
  dy: number;
  /** The last event of this frame. */
  e: PointerEvent;
  /** Every point the pointer passed this frame (coalesced), oldest first. */
  points: PointerEvent[];
}

export interface GestureHandlers {
  /** Screen pixels the pointer must go before the gesture starts moving (default 0). */
  threshold?: number;
  onMove?: (m: GestureMove) => void;
  /** Let go; `moved` is false for a click. */
  onEnd?: (moved: boolean, e: PointerEvent) => void;
  /** Escape, a lost window or a cancelled pointer: put things back. */
  onCancel?: () => void;
}

/** Starts a gesture from a pointer press. Returns a function that cancels it. */
export function startGesture(
  down: { clientX: number; clientY: number; pointerId: number; currentTarget: EventTarget | null },
  h: GestureHandlers,
): () => void {
  const target = down.currentTarget as Element | null;
  try {
    target?.setPointerCapture?.(down.pointerId);
  } catch {
    // A pointer that's already gone can't be captured; window listeners still follow it.
  }
  const x0 = down.clientX;
  const y0 = down.clientY;
  const threshold = h.threshold ?? 0;
  let moved = threshold === 0;
  let frame = 0;
  let last: PointerEvent | null = null;
  let points: PointerEvent[] = [];

  const flush = () => {
    frame = 0;
    if (!last) return;
    const e = last;
    const pts = points;
    last = null;
    points = [];
    h.onMove?.({ dx: e.clientX - x0, dy: e.clientY - y0, e, points: pts });
  };
  const move = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    if (!moved) {
      if (Math.hypot(e.clientX - x0, e.clientY - y0) < threshold) return;
      moved = true;
    }
    last = e;
    const coalesced = e.getCoalescedEvents?.();
    points.push(...(coalesced && coalesced.length > 0 ? coalesced : [e]));
    if (!frame) frame = requestAnimationFrame(flush);
  };
  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", cancel);
    try {
      target?.releasePointerCapture?.(down.pointerId);
    } catch {
      // Already let go.
    }
  };
  const up = (e: PointerEvent) => {
    if (e.pointerId !== down.pointerId) return;
    if (moved && last) flush();
    stop();
    h.onEnd?.(moved, e);
  };
  const cancel = () => {
    stop();
    h.onCancel?.();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("keydown", key, true);
  window.addEventListener("blur", cancel);
  return cancel;
}
