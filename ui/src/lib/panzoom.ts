// One pan/zoom gesture model for every canvas in the app (Versions board, Play, Kineto).
// Each surface keeps its own camera and drawing; this only turns input into zoomAt/panBy in screen pixels.
//   mouse wheel → zoom at the cursor        shift + wheel → pan sideways
//   trackpad pinch / ⌘·Ctrl + wheel → zoom  trackpad two-finger scroll → pan
//   with `drag`: left-drag where it allows, or middle-drag → pan

export type Camera = {
  /** Scale by `f` around a point in the element's own pixels. */
  zoomAt(sx: number, sy: number, f: number): void;
  /** Move the content by screen pixels. */
  panBy(dx: number, dy: number): void;
};

export type PanZoomOptions = {
  /** Called once per frame after any change, for surfaces that draw on demand. */
  onChange?: () => void;
  /** Whether a left-button press starts a pan; with it set, middle button pans too. Omit to leave dragging to the surface. */
  drag?: (e: PointerEvent) => boolean;
};

// Speeds, shared by every canvas. Zoom follows the size of each wheel step, so high-resolution and smooth-scrolling
// wheels (many small events per notch) zoom as much as a classic one: about 10% per notch, 0.5% per pinch pixel.
const WHEEL_ZOOM = 0.001;
const PINCH_ZOOM = 0.005;
const PAN = 0.6;
const LINE = 16;
// One event never zooms more than a notch, however fast the wheel spins.
const step = (dy: number, speed: number) => Math.exp(-Math.max(-100, Math.min(100, dy)) * speed);

// A wheel notch, not a trackpad. Chrome and Safari report trackpad scrolls with wheelDeltaY === -3 × deltaY;
// a mouse moves in lines (Firefox) or in steps of 120.
function isMouse(e: WheelEvent) {
  if (e.deltaMode !== 0) return true;
  const w = (e as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
  return !!w && e.deltaX === 0 && w % 120 === 0 && Math.abs(w) !== Math.abs(e.deltaY) * 3;
}

export function panZoom(el: HTMLElement, cam: Camera, o: PanZoomOptions = {}) {
  let frame = 0;
  const changed = () => {
    if (!o.onChange || frame) return;
    frame = requestAnimationFrame(() => ((frame = 0), o.onChange!()));
  };
  const local = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = el.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const [x, y] = local(e);
    const unit = e.deltaMode === 1 ? LINE : e.deltaMode === 2 ? el.clientHeight : 1;
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    const mouse = isMouse(e);
    if (e.ctrlKey || e.metaKey) cam.zoomAt(x, y, step(dy, mouse ? WHEEL_ZOOM : PINCH_ZOOM));
    else if (mouse && e.shiftKey) cam.panBy(-(dy || dx) * PAN, 0);
    else if (mouse) cam.zoomAt(x, y, step(dy, WHEEL_ZOOM));
    else cam.panBy(-dx * PAN, -dy * PAN);
    changed();
  };

  // Safari pinches with gesture events instead of ctrl + wheel.
  let scale = 1;
  const gesture = (e: Event & { scale?: number; clientX?: number; clientY?: number }) => {
    e.preventDefault();
    if (e.type === 'gesturestart') return void (scale = 1);
    const [x, y] = local({ clientX: e.clientX ?? 0, clientY: e.clientY ?? 0 });
    cam.zoomAt(x, y, (e.scale ?? 1) / scale);
    scale = e.scale ?? 1;
    changed();
  };

  let pan: { x: number; y: number; id: number } | null = null;
  const down = (e: PointerEvent) => {
    if (!o.drag || (e.button !== 1 && !(e.button === 0 && o.drag(e)))) return;
    e.preventDefault();
    pan = { x: e.clientX, y: e.clientY, id: e.pointerId };
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  };
  const move = (e: PointerEvent) => {
    if (!pan || e.pointerId !== pan.id) return;
    cam.panBy(e.clientX - pan.x, e.clientY - pan.y);
    pan.x = e.clientX;
    pan.y = e.clientY;
    changed();
  };
  const up = (e: PointerEvent) => {
    if (!pan || e.pointerId !== pan.id) return;
    pan = null;
    el.classList.remove('dragging');
  };

  el.addEventListener('wheel', wheel, { passive: false });
  for (const t of ['gesturestart', 'gesturechange']) el.addEventListener(t, gesture as EventListener);
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);

  return {
    /** Zoom buttons: scale around the middle of the surface. */
    zoomCenter(f: number) {
      cam.zoomAt(el.clientWidth / 2, el.clientHeight / 2, f);
      changed();
    },
    dispose() {
      cancelAnimationFrame(frame);
      el.removeEventListener('wheel', wheel);
      for (const t of ['gesturestart', 'gesturechange']) el.removeEventListener(t, gesture as EventListener);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    },
  };
}
