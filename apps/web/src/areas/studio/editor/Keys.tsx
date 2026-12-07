import { useEffect, useRef, useState } from "react";
import type { EditClip } from "@/generated/EditClip";
import type { Keyframe } from "@/generated/Keyframe";
import { Button, InspectorSection, Segmented, Select } from "@/kit";
import { Trash2 } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { effectDef } from "../engine/effects";
import { clipEnd } from "../engine/ops";
import { keyed } from "../engine/time";
import { useEditor } from "./context";
import {
  EASES,
  keyAt,
  keyedProps,
  localAt,
  plainValue,
  propName,
  toggleKeyOps,
  valueAt,
} from "./keyframes";

/** The playhead, updated at most ten times a second (for values shown at the playhead). */
export function usePlayhead(): number {
  const { engine } = useEditor();
  const [t, setT] = useState(engine?.time ?? 0);
  useEffect(() => {
    if (!engine) return;
    let last = 0;
    return engine.watch(() => {
      const now = performance.now();
      if (engine.isPlaying && now - last < 100) return;
      last = now;
      const v = Math.round(engine.time);
      setT((old) => (old === v ? old : v));
    });
  }, [engine]);
  return t;
}

/** The value a slider shows: the keyed value at the playhead when the property has keys. */
export function useShown(clip: EditClip, prop: string, plain: number): number {
  const t = usePlayhead();
  return clip.keyframes[prop]?.length ? valueAt(clip, prop, localAt(clip, t)) : plain;
}

/** ◆ next to a setting (pro tools): a key at the playhead on or off. */
export function KeyToggle({ clip, prop }: { clip: EditClip; prop: string }) {
  const ed = useEditor();
  const t = usePlayhead();
  if (!ed.pro) return null;
  const frame = 1e6 / ed.doc.settings.fps;
  const keys = clip.keyframes[prop] ?? [];
  const here = !!keyAt(clip, prop, localAt(clip, t), frame);
  return (
    <button
      type="button"
      title={here ? "Remove the key here" : "Add a key here"}
      aria-label={`${here ? "Remove" : "Add"} a ${propName(clip, prop)} key at the playhead`}
      aria-pressed={here}
      onClick={() => ed.apply(toggleKeyOps(clip, prop, ed.engine?.time ?? 0, frame))}
      className="ml-1 inline-grid size-3.5 place-items-center align-middle"
    >
      <span
        className={cn(
          "size-2 rotate-45 rounded-[1px] border",
          here
            ? "border-accent bg-accent"
            : keys.length
              ? "border-accent bg-transparent"
              : "border-faint bg-transparent hover:border-fg",
        )}
      />
    </button>
  );
}

const W = 232;
const H = 110;
const PAD = 8;

/**
 * The curve editor (pro tools): one keyed property over the clip. Drag a key to move it in time
 * and value, click it to pick its ease or delete it, double-click the curve to add one, click
 * anywhere else to move the playhead there.
 */
export function KeysSection({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const t = usePlayhead();
  const props = keyedProps(clip);
  const [prop, setProp] = useState<string | null>(null);
  const [picked, setPicked] = useState<number | null>(null);
  const drag = useRef<{ from: Keyframe; moved: boolean } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  if (!ed.pro) return null;
  const name = (kind: string) => effectDef(kind)?.name ?? kind;
  const p = prop && props.includes(prop) ? prop : props[0];
  if (!p) {
    return (
      <InspectorSection title="Keyframes">
        <p className="text-faint text-xs">
          Press ◆ next to a setting to add a key at the playhead. Settings with keys change over the
          clip.
        </p>
      </InspectorSection>
    );
  }
  const keys = clip.keyframes[p] ?? [];
  const len = Math.max(1, clipEnd(clip) - clip.start);
  const values = [...keys.map((k) => k.value), plainValue(clip, p)];
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (hi - lo < 1e-6) {
    lo -= 1;
    hi += 1;
  }
  const span = hi - lo;
  lo -= span * 0.15;
  hi += span * 0.15;
  const x = (local: number) => PAD + (local / len) * (W - PAD * 2);
  const y = (v: number) => H - PAD - ((v - lo) / (hi - lo)) * (H - PAD * 2);
  const at = (e: { clientX: number; clientY: number }) => {
    const r = (svg.current as SVGSVGElement).getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const py = ((e.clientY - r.top) / r.height) * H;
    return {
      local: Math.max(0, Math.min(len - 1, ((px - PAD) / (W - PAD * 2)) * len)),
      value: lo + ((H - PAD - py) / (H - PAD * 2)) * (hi - lo),
    };
  };
  const frame = 1e6 / ed.doc.settings.fps;
  const snapT = (v: number) => Math.round(v / frame) * frame;
  const moveOps = (from: Keyframe, to: Keyframe) => [
    { op: "removeKeyframe" as const, clip: clip.id, prop: p, t: from.t },
    { op: "setKeyframe" as const, clip: clip.id, prop: p, key: to },
  ];
  let path = "";
  for (let i = 0; i <= 64; i++) {
    const local = (i / 64) * len;
    path += `${i ? "L" : "M"}${x(local).toFixed(1)},${y(keyed(keys, local, 0)).toFixed(1)}`;
  }
  const head = localAt(clip, t);
  const sel = keys.find((k) => k.t === picked);
  return (
    <InspectorSection title="Keyframes">
      <div className="grid gap-2">
        {props.length > 1 ? (
          <Select
            label="Setting"
            value={p}
            onChange={(v) => {
              setProp(v);
              setPicked(null);
            }}
            options={props.map((q) => ({ value: q, label: propName(clip, q, name) }))}
          />
        ) : (
          <span className="text-muted text-xs">{propName(clip, p, name)}</span>
        )}
        <svg
          ref={svg}
          viewBox={`0 0 ${W} ${H}`}
          role="img"
          aria-label="The setting over the clip, with its keys"
          className="w-full touch-none rounded-[var(--radius-control)] bg-surface"
          onPointerDown={(e) => {
            if ((e.target as Element).getAttribute("data-key")) return;
            const a = at(e);
            ed.engine?.seek(clip.start + a.local);
            setPicked(null);
          }}
          onDoubleClick={(e) => {
            const a = at(e);
            const local = snapT(a.local);
            ed.apply([
              {
                op: "setKeyframe",
                clip: clip.id,
                prop: p,
                key: { t: local, value: keyed(keys, local, plainValue(clip, p)), ease: "inOut" },
              },
            ]);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const a = at(e);
            d.moved = true;
            ed.preview(moveOps(d.from, { ...d.from, t: snapT(a.local), value: a.value }));
          }}
          onPointerUp={(e) => {
            const d = drag.current;
            drag.current = null;
            if (!d?.moved) return;
            const a = at(e);
            const to = { ...d.from, t: snapT(a.local), value: a.value };
            ed.preview(null);
            ed.apply(moveOps(d.from, to));
            setPicked(to.t);
          }}
        >
          <line
            x1={x(head)}
            x2={x(head)}
            y1={0}
            y2={H}
            className="stroke-accent"
            strokeWidth={1}
            opacity={0.6}
          />
          <path d={path} fill="none" className="stroke-fg" strokeWidth={1.5} opacity={0.8} />
          {keys.map((k) => (
            <rect
              key={k.t}
              data-key="1"
              x={x(k.t) - 4}
              y={y(k.value) - 4}
              width={8}
              height={8}
              transform={`rotate(45 ${x(k.t)} ${y(k.value)})`}
              className={cn(
                "cursor-grab",
                k.t === picked ? "fill-accent stroke-accent" : "fill-surface-2 stroke-fg",
              )}
              strokeWidth={1.2}
              onPointerDown={(e) => {
                e.stopPropagation();
                (svg.current as SVGSVGElement).setPointerCapture(e.pointerId);
                drag.current = { from: k, moved: false };
                setPicked(k.t);
                ed.engine?.seek(clip.start + k.t);
              }}
            />
          ))}
        </svg>
        {sel ? (
          <div className="grid gap-1.5">
            <Segmented
              label="How it moves to the next key"
              value={sel.ease}
              onChange={(ease) =>
                ed.apply([
                  {
                    op: "setKeyframe",
                    clip: clip.id,
                    prop: p,
                    key: { ...sel, ease: ease as Keyframe["ease"] },
                  },
                ])
              }
              options={EASES.map((e) => ({ value: e.id, label: e.name }))}
            />
            <div className="flex items-center gap-2 text-2xs text-faint">
              <span className="grow">
                At {(sel.t / 1e6).toFixed(2)} s · {Math.round(sel.value * 100) / 100}
              </span>
              <Button
                size="sm"
                variant="ghost"
                icon={Trash2}
                onClick={() => {
                  ed.apply([{ op: "removeKeyframe", clip: clip.id, prop: p, t: sel.t }]);
                  setPicked(null);
                }}
              >
                Delete key
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-2xs text-faint">
            Drag a key to move it. Click one for its ease. Double-click to add one.
            {keyAt(clip, p, head, frame) ? "" : " ◆ adds one at the playhead."}
          </p>
        )}
      </div>
    </InspectorSection>
  );
}
