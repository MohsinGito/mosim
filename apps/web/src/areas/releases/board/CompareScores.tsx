import { type PointerEvent as ReactPointerEvent, useRef, useState } from "react";
import type { BoardItem } from "@/generated/BoardItem";
import type { BoardMeasure } from "@/generated/BoardMeasure";
import { cn } from "@/lib/utils";
import { VIEW } from "../plan";
import type { PlanBoardState } from "./state";

/**
 * A compare's scores, under its options: a map of two measures at a time (the user picks which,
 * taps a dot to pick that option, drags one to say where it really is) and a table of every score.
 * The agent reads it all back in words, the user's own scores marked.
 */

/** Each option's colour, by its place (its letter). */
export const OPTION_INK = [
  "var(--iris)",
  "var(--ok)",
  "var(--warn)",
  "var(--bad)",
  "var(--info)",
  "var(--accent)",
];
export const optionInk = (i: number) => OPTION_INK[i % OPTION_INK.length] ?? "var(--iris)";
export const optionLetter = (i: number) => String.fromCharCode(65 + Math.min(25, i));

/** The map's size, and the room its axis menus take above and below it. */
const MAP_W = 300;
const MENU = 26;
const MAP_H = VIEW.scores - 2 * MENU - 8;
/** Room inside the map, so dots at 0 or 10 stay whole. */
const INSET = 22;

/** The two measures the map shows, across and up: the item's `axes`, else its first two. */
function axesOf(item: BoardItem): [BoardMeasure | undefined, BoardMeasure | undefined] {
  const measures = item.measures ?? [];
  const named = (n?: string) => measures.find((m) => m.name === n);
  const [x, y] = item.axes ?? [];
  if (named(x) && named(y)) return [named(x), named(y)];
  return [measures[0], measures[1]];
}

const clampScore = (v: number) => Math.round(Math.min(10, Math.max(0, v)) * 2) / 2;

export function CompareScores({ item, plan }: { item: BoardItem; plan: PlanBoardState }) {
  const measures = item.measures ?? [];
  const options = item.options ?? [];
  const [xm, ym] = axesOf(item);
  const area = useRef<HTMLDivElement>(null);
  /** A dot being dragged: where it is now, in scores. */
  const [drag, setDrag] = useState<{ i: number; x: number; y: number } | null>(null);

  const setAxes = (which: 0 | 1, name: string) =>
    plan.act.update(item.id, (it) => {
      const [x, y] = axesOf(it);
      const next: [string, string] = [x?.name ?? "", y?.name ?? ""];
      next[which] = name;
      return { ...it, axes: next };
    });

  /** Where a score sits on the map, in its own pixels. */
  const at = (x: number, y: number): [number, number] => [
    INSET + (x / 10) * (MAP_W - 2 * INSET),
    MAP_H - INSET - (y / 10) * (MAP_H - 2 * INSET),
  ];
  /** The scores under a point on screen (the map may be zoomed: it's measured as drawn). */
  const scoresAt = (cx: number, cy: number): [number, number] => {
    const r = area.current?.getBoundingClientRect();
    if (!r) return [0, 0];
    const px = ((cx - r.left) / r.width) * MAP_W;
    const py = ((cy - r.top) / r.height) * MAP_H;
    return [
      clampScore(((px - INSET) / (MAP_W - 2 * INSET)) * 10),
      clampScore(((MAP_H - INSET - py) / (MAP_H - 2 * INSET)) * 10),
    ];
  };

  const press = (e: ReactPointerEvent<HTMLButtonElement>, i: number) => {
    if (e.button !== 0 || !xm || !ym) return;
    e.stopPropagation();
    e.preventDefault();
    const start = [e.clientX, e.clientY];
    let moved = false;
    let last: [number, number] | null = null;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - (start[0] ?? 0), ev.clientY - (start[1] ?? 0)) < 3)
        return;
      moved = true;
      last = scoresAt(ev.clientX, ev.clientY);
      setDrag({ i, x: last[0], y: last[1] });
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDrag(null);
      const title = options[i]?.title;
      if (!moved || !last) {
        // A tap picks that option (again: unpicks it).
        if (title)
          plan.act.update(item.id, (it) => {
            const { answer, ...rest } = it;
            return answer === title ? rest : { ...rest, answer: title };
          });
        return;
      }
      const [x, y] = last;
      plan.act.update(item.id, (it) => ({
        ...it,
        options: (it.options ?? []).map((o, j) => {
          if (j !== i) return o;
          const theirs = [...new Set([...(o.theirs ?? []), xm.name, ym.name])];
          return { ...o, scores: { ...(o.scores ?? {}), [xm.name]: x, [ym.name]: y }, theirs };
        }),
      }));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // The better corner: where both measures are better (one only: its better half).
  const better = (m?: BoardMeasure) =>
    m?.better === "low" || m?.better === "high" ? m.better : null;
  const bx = better(xm);
  const by = better(ym);
  const shade =
    bx || by
      ? {
          left: bx === "high" ? MAP_W / 2 : 0,
          width: bx ? MAP_W / 2 : MAP_W,
          top: by === "low" ? MAP_H / 2 : 0,
          height: by ? MAP_H / 2 : MAP_H,
        }
      : null;

  return (
    <div
      className="flex shrink-0"
      style={{ height: VIEW.scores, gap: VIEW.gap * 2, marginTop: VIEW.gap }}
    >
      <div className="flex shrink-0 flex-col gap-1" style={{ width: MAP_W }}>
        <AxisMenu label="Up" value={ym?.name} measures={measures} onPick={(n) => setAxes(1, n)} />
        <div
          ref={area}
          className="relative overflow-hidden rounded-[var(--radius-control)] bg-bg-2 ring-1 ring-line"
          style={{ width: MAP_W, height: MAP_H }}
        >
          {shade ? (
            <div
              className="absolute bg-ok/10"
              style={{ left: shade.left, top: shade.top, width: shade.width, height: shade.height }}
            >
              <span className="absolute top-1.5 left-2 text-2xs font-medium text-ok">
                Best spot
              </span>
            </div>
          ) : null}
          {/* The ends of each measure, in its own words. */}
          <span className="absolute bottom-1 left-2 text-2xs text-faint">{xm?.low}</span>
          <span className="absolute right-2 bottom-1 text-2xs text-faint">{xm?.high}</span>
          {ym?.high ? (
            <span className="absolute top-1.5 right-2 text-2xs text-faint">↑ {ym.high}</span>
          ) : null}
          {xm && ym
            ? options.map((o, i) => {
                const moving = drag?.i === i ? drag : null;
                const sx = moving?.x ?? o.scores?.[xm.name];
                const sy = moving?.y ?? o.scores?.[ym.name];
                if (sx === undefined || sy === undefined) return null;
                const [px, py] = at(sx, sy);
                const picked = item.answer === o.title;
                return (
                  <button
                    // biome-ignore lint/suspicious/noArrayIndexKey: options are in order; their letters are their places.
                    key={i}
                    type="button"
                    data-ui
                    title={`${o.title}: ${xm.name} ${sx}, ${ym.name} ${sy}. Tap to pick, drag to move.`}
                    aria-label={`${o.title}: ${xm.name} ${sx}, ${ym.name} ${sy}`}
                    onPointerDown={(e) => press(e, i)}
                    className={cn(
                      "absolute grid size-8 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none place-items-center rounded-full text-xs font-bold text-bg shadow-raised transition-transform duration-[var(--dur-fast)] hover:scale-110",
                      picked && "ring-2 ring-fg ring-offset-2 ring-offset-bg-2",
                      moving && "scale-110 cursor-grabbing",
                    )}
                    style={{ left: px, top: py, background: optionInk(i) }}
                  >
                    {optionLetter(i)}
                  </button>
                );
              })
            : null}
        </div>
        <AxisMenu
          label="Across"
          value={xm?.name}
          measures={measures}
          onPick={(n) => setAxes(0, n)}
        />
      </div>
      <ScoreTable item={item} drag={drag} xm={xm} ym={ym} />
    </div>
  );
}

function AxisMenu({
  label,
  value,
  measures,
  onPick,
}: {
  label: string;
  value: string | undefined;
  measures: BoardMeasure[];
  onPick: (name: string) => void;
}) {
  return (
    <label className="flex items-center gap-1.5 text-xs text-faint" style={{ height: MENU - 4 }}>
      {label}
      <select
        data-ui
        value={value ?? ""}
        onChange={(e) => onPick(e.currentTarget.value)}
        onPointerDown={(e) => e.stopPropagation()}
        className="h-6 min-w-0 flex-1 rounded-[var(--radius-small)] border border-line-2 bg-surface-2 px-1.5 text-xs text-fg outline-none"
      >
        {measures.map((m) => (
          <option key={m.name} value={m.name}>
            {m.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Every score at a glance: a row per measure, a column per option; the user's own in bold. */
function ScoreTable({
  item,
  drag,
  xm,
  ym,
}: {
  item: BoardItem;
  drag: { i: number; x: number; y: number } | null;
  xm: BoardMeasure | undefined;
  ym: BoardMeasure | undefined;
}) {
  const options = item.options ?? [];
  return (
    <div className="min-w-0 flex-1 overflow-hidden">
      <table className="w-full border-separate border-spacing-y-1 text-xs">
        <thead>
          <tr>
            <th />
            {options.map((o, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: options are in order; their letters are their places.
              <th key={i} title={o.title} className="px-1 pb-1">
                <span
                  className="inline-grid size-5 place-items-center rounded-full text-2xs font-bold text-bg"
                  style={{ background: optionInk(i) }}
                >
                  {optionLetter(i)}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(item.measures ?? []).map((m) => {
            const shown = m.name === xm?.name || m.name === ym?.name;
            return (
              <tr key={m.name}>
                <td
                  className={cn(
                    "max-w-0 truncate pr-2 text-left",
                    shown ? "text-fg" : "text-muted",
                  )}
                >
                  {m.name}
                  {m.better ? (
                    <span className="text-faint">
                      {" "}
                      · {m.better === "low" ? "lower" : "higher"} is better
                    </span>
                  ) : null}
                </td>
                {options.map((o, i) => {
                  const moving =
                    drag?.i === i
                      ? m.name === xm?.name
                        ? drag.x
                        : m.name === ym?.name
                          ? drag.y
                          : null
                      : null;
                  const v = moving ?? o.scores?.[m.name];
                  const theirs = (o.theirs ?? []).includes(m.name);
                  return (
                    <td
                      // biome-ignore lint/suspicious/noArrayIndexKey: options are in order; their letters are their places.
                      key={i}
                      title={theirs ? "Your score" : "The agent's guess"}
                      className={cn(
                        "w-9 rounded-[var(--radius-small)] bg-surface-2 text-center tabular-nums",
                        theirs ? "font-semibold text-fg" : "text-muted",
                      )}
                    >
                      {v ?? "–"}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-1 text-2xs text-faint">0 to 10 · bold: yours (dragged on the map)</p>
    </div>
  );
}
