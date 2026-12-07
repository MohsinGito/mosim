import { useEffect, useMemo, useRef } from "react";
import type { Board as BoardFiles } from "@/generated/Board";
import { BoardCanvas, useCanvasFit, useCanvasView } from "./Canvas";
import { contentBounds } from "./geometry";
import { usePlanBoard } from "./state";

/**
 * A board on its own canvas, the whole canvas being the board: the Design board, a design
 * part's, a session's. It keeps what's on it in view until the user pans or zooms, and opens
 * where the user left it.
 * `width` is where its items start out (it grows with what's put on it); `refitOn` brings
 * everything back into view each time it changes (the dock going full screen).
 */
export function Board({
  boardKey,
  board,
  width,
  label,
  liveOwner,
  refitOn,
}: {
  boardKey: string;
  board: BoardFiles;
  width: number;
  label: string;
  /** The shared game's slot name for this board's live game. */
  liveOwner: string;
  refitOn?: unknown;
}) {
  const canvas = useCanvasView(boardKey);
  const plan = usePlanBoard({ key: boardKey, board }, width, canvas.viewCenter);
  const { x, y, w, h } = contentBounds(plan.layout);
  const bounds = useMemo(() => ({ x, y, w, h }), [x, y, w, h]);
  const refit = useCanvasFit(canvas, bounds);
  const refitRef = useRef(refit);
  refitRef.current = refit;
  useEffect(() => {
    if (refitOn !== undefined) refitRef.current();
  }, [refitOn]);
  return (
    <BoardCanvas
      canvas={canvas}
      refit={refit}
      plan={plan}
      label={label}
      frame={false}
      liveOwner={liveOwner}
    />
  );
}
