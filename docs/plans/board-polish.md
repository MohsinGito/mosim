# Board polish: smooth, professional, Excalidraw-grade

Status: built · 2026-11-23 · code in `apps/web/src/areas/releases/board/`. Kept: dragging the empty canvas pans (shift-drag picks with a box).

## Goal

The board (the release plan board above the Flow, and a session's board in the dock) should feel as
smooth and exact as Excalidraw: panning, zooming, picking, moving, resizing, linking, drawing and
erasing. **No new tools or item types.** It's the same features, rebuilt to feel right. There are two
small additions the user asked for:

- **Select all** with ⌘A / Ctrl+A, then move or delete everything together.
- **Every change undoable and redoable** through the app's one undo system (`lib/history.ts`).

## What's there now (map)

| File | Lines | What it holds |
|---|---|---|
| `apps/web/src/areas/releases/PlanBoard.tsx` | 2059 | Everything: state hook `usePlanBoard`, its own undo stack, `PlanLayer` (items, arrows, groups, bars), `PlanCapture` (tool gestures), `ItemView`, `GroupView`, `LinkHandles`, `CornerHandle`, `ItemBar`, `ManyBar`, `ArrowWord`, `PlanTools` + keys, item bodies (note, text, mockup, image, sketch, voice, question) |
| `apps/web/src/areas/releases/BoardCanvas.tsx` | 397 | `useCanvasView` (pan/zoom state), `useCanvasFit` (fit, wheel), `BoardCanvas` (pan drag, shift-lasso, paste/drop, zoom bar) |
| `apps/web/src/areas/releases/plan.ts` | 300 | Geometry: `boardLayout`, `itemSize`, `resized`, `membersOf`, `groupAround`, marks to SVG, arrow heads |
| `apps/web/src/areas/releases/pointing.ts` | 53 | Picks store (what the user points at, for the agent) |
| `apps/web/src/areas/releases/Flow.tsx` | 867 | Hosts `BoardCanvas` for a release, flow nodes as `children` |
| `apps/web/src/dock/SessionBoard.tsx` | 83 | Hosts `BoardCanvas` for a session board |
| `apps/web/src/areas/releases/LiveGame.tsx` | 386 | Live game panel, its own corner resize |
| `apps/web/src/lib/history.ts` | — | The central undo system: snapshot `History<T>`, `useHistory`, `useUndoKeys`, `useUndoTop` |

Data path: every edit is an RPC (`board.write`, `board.move`, `board.delete`, `board.media`). The board
comes back through the file watcher topic (`board/<id>`, or `release.plan`), so each edit is a round trip.
Only `at` (position) is shown optimistically (the `dragged` map).

## What's wrong today (found in the code)

### Snapping and flicker
1. **Resize snaps back.** `ItemView` clears its live size on pointer up and then writes. The item jumps to
   the old size until the watcher echoes, then jumps again. Group resize, note colour, text edits, arrow words
   and question answers all work the same way. Only moves are optimistic.
2. **Drawings flash.** After the pen has rested for 1.2 s, the marks are uploaded as an SVG, and they
   disappear before the new sketch item arrives (`saveMarks` slices marks after `addFile`, while the item is
   still in flight). Pictures that are pasted or dropped show nothing until upload, write and echo are all done.

### Jank
3. **Every pan or zoom re-renders everything.** `useCanvasView` keeps `view` in React state inside `Flow` /
   `SessionBoard`. Each wheel tick re-renders the host, every flow node, every board item and every mockup.
   Nothing is batched with rAF.
4. **Every drag frame re-renders everything.** `setDrag` lives in `usePlanBoard`, which is called by the
   host, so each `pointermove` re-renders the whole Flow plus all items. `ItemView` isn't memoised.
5. **Freehand is O(n²) and jagged.** Each move copies the whole points array (`update`), it doesn't read
   `getCoalescedEvents()`, and the path is straight `L` segments with no smoothing.
6. **All mockup iframes stay live** at every zoom level, even when they're off screen.

### Handles, selection, cursors
7. Resize works from the **bottom-right corner only**. It's an 11px square pushed 10px outside, sized with
   `/scale` math inside the scaled layer, so it's fuzzy at odd zooms.
8. Selection is an `outline-offset-4` on each item, and its radius depends on the item. A multi-pick has **no
   common box**, and there's no hover outline.
9. **Four link dots show on every picked item** all the time, which adds clutter. While linking, the target
   isn't highlighted, and dropping on empty space silently does nothing.
10. Cursors: items show `cursor-default` (there's no move cursor), handles have one cursor, and the tool
    cursors are generic (`cursor-copy`, `cursor-cell`).
11. Bars (`ItemBar`, `ManyBar`) pop in with no fade, and they're scaled by `1/scale` inside the canvas
    transform.

### Arrows
12. `curve()` always uses horizontal tangents, so vertical links draw a crooked S.
13. Every arrow leaves from a side's centre, so several links on one side overlap.
14. The arrow-head `marker` fill is hard-coded to `--muted`, so a picked arrow has an accent line with a grey head.
15. The label sits at the straight-line midpoint, not on the curve.
16. **Arrows lag during resize:** the live size is local to `ItemView`, so arrows only catch up after the echo.

### Gestures
17. Six copies of "window `pointermove`/`pointerup` listeners" (drag, resize, group resize, link, tools
    grip, LiveGame resize). None use pointer capture, none handle `pointercancel` or blur, and Escape can't
    cancel. A pointer released outside the window can leave a drag stuck.
18. Wheel: `deltaMode` (line or page) isn't normalised, so mouse wheels on some systems zoom or pan too
    much. Zoom buttons and fit jump with no easing. The zoom range is narrow (30–160%), and the dot grid gets
    dense when zoomed out.
19. The eraser deletes on touch: one RPC and one undo step per item, with no preview.

### Undo (the user's ask)
20. The board has **its own async `Step` stack**. Only the keys are shared, through `useUndoKeys`. Gaps:
    - deleting an item that has a file (picture, sketch, voice, grab) is **not undoable**;
    - adding a file (picture, sketch, voice, grab) can be undone but **not redone**;
    - delete-many and erase-drag make **one step per item**;
    - fast ⌘Z presses race (steps are async and not queued);
    - steps don't merge (typing a colour twice, nudging).

### Select all (the user's ask)
21. There's no ⌘A. Picks only come from click, shift-click and shift-drag lasso.

## How it should feel (target)

Same tools, same items, same files. The interaction model matches Excalidraw:

- **Pan/zoom:** 60fps, pinch and ⌘/Ctrl-wheel zoom around the pointer, and the wheel pans (normalised for
  mouse and trackpad). Zoom buttons and fit ease over about 180ms (`--dur-panel`). Range 10%–400%. The dot
  grid fades out below about 40% zoom.
- **Hover:** a thin accent outline on the item under the pointer (Select tool), and a move cursor over picked items.
- **Selection:** one selection box in screen space (1px accent, small padding) around the single pick or
  around all picks. Resize handles are drawn at a fixed screen size, so they stay crisp at any zoom. Each handle
  has its own cursor.
- **Resize:** the item, its arrows and its group frame update live in the same frame. The new size stays on
  release, with no snap-back. Pictures, drawings and mockups keep their shape, and Shift frees it for notes
  and text (and vice versa), as in Excalidraw.
- **Move:** the drag starts after 3px, follows the pointer with no lag, and arrows follow. Escape cancels and
  puts things back.
- **Link:** the link dots show only on hover of a picked item's side. While pulling, the item under the pointer
  gets a highlight, and the preview line uses the same routing as a real arrow.
- **Arrows:** they leave from the facing side, with tangents that match that side (vertical links curve
  vertically). Several links on one side spread along it. The head takes the line's colour, and the label sits
  on the curve with a background pill.
- **Draw:** strokes are smoothed (a Catmull-Rom spline, or `perfect-freehand` if we accept the dependency)
  and use coalesced events. The marks stay on screen until the saved sketch is showing.
- **Erase:** what the eraser touches fades to 30% while dragging, and it's removed on release as **one** step.
- **Pictures:** a dropped or pasted picture shows at once from a local `blob:` URL while it uploads.
- **Bars:** they fade and scale in over `--dur-fast`. They're placed in screen space above the selection box
  and flip below it near the top edge.
- **⌘A:** picks everything on the board (not the Flow's nodes). Then drag, Delete, or the many-bar works on
  all of it.
- **Undo:** every change made on the board is one step, through the central history, including file items,
  group-all, erase-drag and resize. Redo works for all of them.

## Design

### 1. Split `PlanBoard.tsx` (no behaviour change)

New folder `apps/web/src/areas/releases/board/`:

```
board/
  state.ts          per-board zustand store: tool, picks link, hover, drag/resize/link previews, editing, draft
  history.ts        board history on lib/history + the sync layer (see 3)
  gestures.ts       usePointerGesture: capture, threshold, rAF, Escape/blur/cancel
  geometry.ts       from plan.ts: layout, hit tests, resize math (8 handles), arrow routing, smoothing
  Canvas.tsx        BoardCanvas + view (from BoardCanvas.tsx)
  ItemsLayer.tsx    items + groups inside the scaled layer (memoised per item)
  ArrowsLayer.tsx   arrows SVG
  Overlay.tsx       screen-space layer: hover outline, selection box, handles, link dots, bars, lasso
  Tools.tsx         PlanTools + keys
  bodies/           Note, Text, Mockup, Image, Sketch, Voice, Question
```

`plan.ts` keeps the release-only parts (bridge state, `boardLayout`'s grow-upward rule). Its tests move with it.

### 2. Transient state out of React's render path

- **View:** keep `{x, y, k}` in a ref plus a tiny store. Apply it with one rAF-batched `style.transform` on
  the world layer and the grid. Components that need `k` (overlay, zoom label) subscribe to the store.
  The host (`Flow`) **doesn't re-render** on pan or zoom.
- **Drag/resize/link previews:** in the board store, not in `usePlanBoard` state. Only the moving items, the
  arrows and the overlay subscribe. `ItemView` is `memo` with a stable `plan` API.
- **Culling:** items whose box is outside the viewport (plus a margin) render a light placeholder. Mockup
  iframes mount only when on screen and at zoom 50% or more. Otherwise their PNG shot is shown (`mosim board
  shot`), or the title card when there's no shot.

### 3. Undo on the central history

**Model:** `useHistory<BoardDoc>`, where `BoardDoc = Record<id, BoardItem>` (with `at`). Each user action is
`record(next)` (or `preview` during a drag/resize, then `settle`). This is the same API as the art and
character editors.

**Sync layer** (`board/history.ts`): after every present change, diff the previous present against the
next one, and send the smallest set of RPCs: `board.write` for changed or new items, `board.move` for
position-only changes, `board.delete` for gone ones. The RPCs are **queued in order** per board, so fast undo
or redo can't race. The present **is** what's shown, which fixes the optimistic snap-backs in 1, 2 and 16 in
one place. The `dragged` map is removed.

**Outside changes** (the agent writes an item, or the watcher echoes our own write): echoes that equal the
present are ignored. True outside changes must not be undone by the user's ⌘Z. Add one small function to
`lib/history.ts`: `rebase(h, patch)`. It applies an outside per-item patch to `present` **and** to every
snapshot in `past`/`future` (for those ids only). Undo then only reverts the user's own changes. Add tests
for it in `history.test.ts`.

**File items:** to make deleting a picture, sketch or voice note undoable, `board.delete` must stop removing
the file straight away. In the engine (`crates/engine/src/board/`): delete moves the media to
`plan/.trash/` (or `boards/<id>/.trash/`), and `board.write` of an item whose `src` is in the trash moves it
back. The trash is cleared when the board is loaded fresh in a new app session. No new RPC is needed. It's
a behaviour change inside `delete_item`/`write_item`, with a test in `board/tests.rs`.

**Batches:** delete-many, erase-drag, ⌘A + Delete, group-picks and move-many are each **one** `record`.
Merge keys: `color:<id>`, `relation:<id>`, and nudge for repeated small changes.

**Keys:** `useUndoKeys` stays the entry point (it already gives the last-used editor the keys). The zoom
bar's undo/redo buttons read `canUndo`/`canRedo` from the kit. The board's own `past`/`future` refs and
`Step` type are removed.

### 4. One gesture helper

`usePointerGesture({ onStart, onMove, onEnd, onCancel, threshold })`: `setPointerCapture` on the target,
`pointermove` batched with rAF (coalesced events passed through for the pen), `pointercancel` + window
`blur` + Escape → `onCancel`. Used by the item drag, the 8 resize handles, group resize, link pull, lasso,
canvas pan, all tools in `PlanCapture`, the tools grip, and LiveGame's resize. This removes the six
hand-rolled listener blocks.

### 5. Selection box, handles, cursors (screen-space overlay)

- The overlay is a sibling of the world layer (not scaled). It maps canvas boxes to the screen with the view.
  Handles are 8×8px with a 1px accent border and a white fill (`bg-surface`), and the hit area is 16px.
- Single pick: the box hugs the item. Multi-pick: one box around all, and resize scales the picks' positions
  and sizes around the opposite corner (Excalidraw behaviour). **Decision:** the 8 handles replace the one
  corner (same feature, every side). Groups use the same handles.
- Hover outline for the Select tool. Cursors are `move` over picks, the matching `*-resize` on each
  handle, `crosshair` for draw/box/arrow/group, `text` for note/text, and a custom eraser dot.
- Bars: placed by the overlay, so no `scale(1/k)`. They fade in and flip below near the top edge.

### 6. Arrows

- Routing in `geometry.ts`: pick the facing sides, then use a cubic with tangents normal to each side, spread
  ports when a side has several arrows, and cut the end at the item's edge plus the head length.
- Draw the head as a path (not a `marker`), so it takes the stroke colour and scales right.
- Label: placed at the curve's `t = 0.5` point, with a `bg-bg-2` pill.
- The link preview uses the same routing. Target item highlight while pulling.

### 7. Drawing, eraser, pictures

- The stroke points live in a ref and render through one `<path>` updated by rAF. Smoothing is applied when the
  path is built and when it's saved (`marksSvg`).
- The marks stay until the sketch item is in the present (the history makes it present at once, with its
  `src` pending). Upload first, then `record`, while the local preview keeps showing.
- Eraser: it collects hits during the gesture and shows them faded, then makes one `record` on release.
  Escape cancels.
- Pictures: `record` an item with a local `blob:` URL at once, upload in the background, then swap `src`.
  If the upload fails, the item is removed and a toast is shown.

### 8. Pan/zoom

- Normalise the wheel (`deltaMode` 1 → ×16, 2 → ×viewport height). Trackpad pinch (`ctrlKey`) uses a finer
  factor than a mouse wheel with ⌘.
- Ease zoom buttons, fit and double-click-fit with rAF over `--dur-panel`. The zoom label can be clicked to
  get a 100% / fit menu.
- `MIN_K = 0.1`, `MAX_K = 4`. The grid uses a second, coarser dot size below 40% zoom.

### 9. Select all

- ⌘A / Ctrl+A when the board has the keys (`hasKeys`) and focus isn't in a field: pick every board item
  (arrows and groups included), switch to the Select tool, and show the many-bar.
- Drag any pick to move all. Delete/Backspace and the many-bar's Delete remove all of them as one step. ⌘Z
  brings everything back.
- It goes into the board's key handler (`usePlanKeys`), next to Delete and Escape. The pointing store gets
  the picks as today.

## Work, in order

Each step ends with `npm run lint && npm run typecheck && npm test` green, and the board working in the
desktop app (`npm run dev`).

1. **Split** `PlanBoard.tsx` into `board/` with no behaviour change. Move tests.
2. **Gesture helper** and swap every hand-rolled listener for it (fixes stuck drags, Escape cancel).
3. **Central undo:** `rebase` in `lib/history.ts` + tests. The board history and in-order RPC sync layer.
   Remove the `Step` stack and the `dragged` map. Engine media trash + test. This fixes snap-backs and makes
   every change undoable and redoable.
4. **Select all** (⌘A) + batch delete/move as one step.
5. **Render path:** view in a ref/store with rAF, memoised items, drag/resize previews in the board store,
   culling and mockup shots when zoomed out.
6. **Overlay:** selection box, 8 handles, hover outline, cursors, bars in screen space, link dots on hover,
   link target highlight.
7. **Arrows:** routing, ports, path heads, label on the curve, live during resize.
8. **Drawing/eraser/pictures:** smoothing, coalesced points, no flash, eraser preview, instant pictures.
9. **Pan/zoom feel:** wheel normalising, easing, range, grid fade.
10. **Pass over the toolbar and bars:** spacing, tooltips with shortcut, fades. Kit components and tokens only.

## Tests

- Unit tests (vitest): `rebase`; the board diff → RPC list; resize math for all 8 handles (keep-shape and
  free); multi-pick scale; arrow routing (sides, tangents, ports); stroke smoothing; wheel normalising;
  select-all picks.
- Engine: delete then rewrite keeps the media; the trash is cleared on a fresh load.
- Manual check in the app (both boards: release plan and dock session): pan/zoom at 10% and 400%, resize from
  every handle, multi-resize, move 50 items, draw fast, erase-drag + undo, delete a picture + undo + redo,
  ⌘A + drag + Delete + undo, an agent edit during an undo run (only the user's change is reverted).

## Not in this plan

Rotation, alignment guides and snapping, copy/paste of items, arrow-key nudging, tool lock, new item types or
tools, and touch pinch. They can come later if wanted.
