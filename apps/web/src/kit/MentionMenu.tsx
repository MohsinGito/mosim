import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";

/** Something a prompt can `@`-mention: a task, a screen, a move… */
export interface Mention {
  /** `kind:id`, what the agent is told about. */
  ref: string;
  /** What the text shows after `@` (its title, else its id). */
  label: string;
  /** The kind in everyday words (`Task`, `Screen`). */
  kind: string;
  /** A second line: its id, or where it lives. */
  detail?: string;
}

/** Finds what `@query` could mean, best first. */
export type SearchMentions = (query: string) => Promise<Mention[]>;

/** The `@query` being typed before the caret: where its `@` is and the words after it. */
export function mentionAt(
  value: string,
  caret: number,
  tokens: string[],
): { at: number; query: string } | null {
  const before = value.slice(0, caret);
  const at = before.lastIndexOf("@");
  if (at < 0 || (at > 0 && !/\s/.test(before[at - 1] ?? ""))) return null;
  const query = before.slice(at + 1);
  if (query.length > 60 || /^\s|\n|\s{2}/.test(query)) return null;
  // The `@` of a token already picked (or a file): not a new search.
  if (tokens.some((t) => value.startsWith(`@${t}`, at))) return null;
  return { at, query };
}

/** Where a character of a textarea is on screen, from a copy of the textarea laid out the same. */
function caretBox(area: HTMLTextAreaElement, index: number): { left: number; top: number } {
  const style = getComputedStyle(area);
  const mirror = document.createElement("div");
  for (const p of [
    "boxSizing",
    "width",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "letterSpacing",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
  ] as const)
    mirror.style[p] = style[p];
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.overflowWrap = "break-word";
  mirror.textContent = area.value.slice(0, index);
  const mark = document.createElement("span");
  mark.textContent = "@";
  mirror.appendChild(mark);
  document.body.appendChild(mirror);
  const rect = area.getBoundingClientRect();
  const box = {
    left: rect.left + mark.offsetLeft - area.scrollLeft,
    top: rect.top + mark.offsetTop - area.scrollTop,
  };
  mirror.remove();
  return box;
}

const WIDTH = 320;

/**
 * The `@` picker beside the caret: what the words after `@` find, to attach one. It never takes
 * focus; the prompt passes it its keys (`keys`).
 */
export function MentionMenu({
  area,
  at,
  query,
  search,
  active,
  onActive,
  onResults,
  onPick,
}: {
  area: HTMLTextAreaElement | null;
  at: number;
  query: string;
  search: SearchMentions;
  active: number;
  onActive: (i: number) => void;
  onResults: (results: Mention[]) => void;
  onPick: (m: Mention) => void;
}) {
  const [results, setResults] = useState<Mention[] | null>(null);
  const [box, setBox] = useState<{ left: number; top: number } | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () =>
        void search(query)
          .then((r) => {
            if (!live) return;
            setResults(r);
            onResults(r);
          })
          .catch(() => live && setResults([])),
      query ? 80 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, search, onResults]);

  useLayoutEffect(() => {
    if (area) setBox(caretBox(area, at));
  }, [area, at]);

  useEffect(() => {
    list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!box) return null;
  // Above the caret (the prompt sits low on screen), below when there's no room.
  const below = box.top < 300;
  const left = Math.max(8, Math.min(box.left - 8, window.innerWidth - WIDTH - 8));
  return createPortal(
    <div
      role="listbox"
      aria-label="Attach"
      style={{
        left,
        width: WIDTH,
        ...(below ? { top: box.top + 24 } : { bottom: window.innerHeight - box.top + 4 }),
      }}
      className="fixed z-50 flex max-h-72 animate-fade-in flex-col rounded-[var(--radius-card)] border border-line-2 bg-surface-2 shadow-float"
      // Clicks pick without taking focus from the prompt.
      onMouseDown={(e) => e.preventDefault()}
    >
      <div ref={list} className="min-h-0 flex-1 overflow-auto p-1">
        {results === null ? (
          <p className="px-2 py-1.5 text-sm text-faint">Looking…</p>
        ) : results.length === 0 ? (
          <p className="px-2 py-1.5 text-sm text-faint">
            Nothing called “{query}”. Keep typing, or Esc to just write.
          </p>
        ) : (
          results.map((m, i) => (
            <button
              key={m.ref}
              type="button"
              role="option"
              aria-selected={i === active}
              data-i={i}
              className={cn(
                "flex w-full items-center gap-2 rounded-[var(--radius-small)] px-2 py-1 text-left",
                i === active && "bg-surface-3",
              )}
              onMouseEnter={() => onActive(i)}
              onClick={() => onPick(m)}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-base text-fg">{m.label}</span>
                {m.detail ? (
                  <span className="block truncate font-mono text-2xs text-faint">{m.detail}</span>
                ) : null}
              </span>
              <span className="shrink-0 text-2xs text-muted">{m.kind}</span>
            </button>
          ))
        )}
      </div>
      <div className="flex gap-3 border-t border-line px-2 py-1 text-2xs text-faint">
        <span>↑↓ choose</span>
        <span>Enter attach</span>
        <span>Esc just type</span>
      </div>
    </div>,
    document.body,
  );
}
