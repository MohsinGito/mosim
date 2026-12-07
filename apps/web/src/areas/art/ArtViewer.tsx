import { type ReactNode, useRef, useState } from "react";
import { boxIn, Commentable, placeWords, type Surface, whereOn } from "@/comments";
import { CanvasViewport } from "../shared/canvas/CanvasViewport";

/** One picture on the viewer. */
export interface Board {
  key: string;
  src: string;
  name: string;
  /** The one comments are drawn on (and measured). */
  primary?: boolean;
}

const GAP = 64;
/** Every picture shows with its longest side this long, so they read alike side by side. */
const SHOW = 480;

/**
 * Pictures shown as they are, side by side (a reference, or a version beside the one before it):
 * pan and zoom, comments on the primary one. Editing happens in the picture editor.
 */
export function ArtViewer({
  boards,
  onMeasured,
  bar,
  info,
  comment,
}: {
  boards: Board[];
  onMeasured?: (size: [number, number]) => void;
  /** Buttons over the canvas, top left. */
  bar?: ReactNode;
  info?: ReactNode;
  comment?: { request: string; title: string; image: string };
}) {
  const [natural, setNatural] = useState<Record<string, [number, number]>>({});
  const primaryImg = useRef<HTMLImageElement>(null);
  const primary = boards.find((b) => b.primary);
  const size = primary ? natural[primary.key] : undefined;
  const surface: Surface | undefined =
    comment && size
      ? {
          label: `the picture ${comment.image}`,
          key: `art:${comment.request}:${comment.image}`,
          resolve: (box) => {
            const el = primaryImg.current;
            const b = el ? boxIn(el, size, box) : null;
            return {
              what: b ? `${placeWords(b, size)} of ${comment.title}` : comment.title,
              detail: [
                `The picture \`${comment.image}\` (${size[0]}×${size[1]} px) of the art request \`art:${comment.request}\` ("${comment.title}").`,
                b ? `Where: ${whereOn(b, size)}.` : "Where: beside the picture, not on it.",
              ],
              refs: [`art:${comment.request}`],
            };
          },
        }
      : undefined;
  return (
    <CanvasViewport
      label="Pictures"
      fitKey={boards.map((b) => b.key).join("|")}
      ready={boards.every((b) => natural[b.key])}
      info={info}
      palette={bar}
      overlay={surface ? <Commentable surface={surface} /> : null}
    >
      {(view) => (
        <div className="flex items-start" style={{ gap: GAP }}>
          {boards.map((b) => {
            const n = natural[b.key];
            const k = n ? SHOW / Math.max(...n) : 1;
            return (
              <div
                key={b.key}
                className="relative"
                style={n ? { width: n[0] * k, height: n[1] * k } : { width: SHOW, height: SHOW }}
              >
                <span
                  data-float
                  className="absolute bottom-full left-0 mb-2 origin-bottom-left rounded-full bg-surface/90 px-2 py-0.5 font-mono text-2xs whitespace-nowrap text-muted shadow-float"
                  style={{ transform: `scale(${1 / view.z})` }}
                >
                  {b.name}
                </span>
                <img
                  ref={b.primary ? primaryImg : undefined}
                  src={b.src}
                  alt={b.name}
                  draggable={false}
                  className="checker block size-full rounded-[var(--radius-sheet)] border border-line shadow-raised"
                  style={{ imageRendering: view.z * k >= 2 ? "pixelated" : "auto" }}
                  onLoad={(e) => {
                    const img = e.currentTarget;
                    const s: [number, number] = [img.naturalWidth, img.naturalHeight];
                    setNatural((x) => ({ ...x, [b.key]: s }));
                    if (b.primary) onMeasured?.(s);
                  }}
                />
              </div>
            );
          })}
        </div>
      )}
    </CanvasViewport>
  );
}
