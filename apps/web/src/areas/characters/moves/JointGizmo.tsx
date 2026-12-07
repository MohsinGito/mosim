import type { Pt, Rig } from "@mosim/runtime/rig";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { partName } from "../animate/words";
import { arrowHead, boneShape, toSegment, unit } from "../rig/gizmo";
import type { StageApi } from "../rig/RigStage";
import type { KeyedChannel } from "./keying";

export type JointTool = "rotate" | "move" | "scale" | "shear";

/** Which handle a drag holds: the whole part, or one axis of it. */
type Axis = "both" | "x" | "y";

/** How near (CSS px) a click must be to a part's bone to pick it. */
const PICK = 16;
/** How near (CSS px) a click must be to an axis handle to hold it. */
const GRAB = 11;

/**
 * Pick a part on the stage and turn, move, size or shear it (doc 19, Animate), like a skeletal
 * editor: click near a part's bone to select it, then drag. Turn follows the pointer around the
 * joint; Move slides it in its parent's space; Size scales by the distance from the joint; Shear
 * leans one axis around it. Move, Size and Shear have an X and a Y handle to hold one axis; a drag
 * anywhere else holds both (Shear: X). Each drag reports the part's wanted local values; the
 * workspace keys them at the frame on screen.
 */
export function JointGizmo({
  api,
  rig,
  tool,
  bones = true,
  selected,
  values,
  onPick,
  onEdit,
}: {
  api: StageApi;
  rig: Rig;
  tool: JointTool;
  /** Draw every bone; off, only the picked part and the one under the pointer show. */
  bones?: boolean;
  /** The picked joint's index, or -1. */
  selected: number;
  /** Its local values at this frame. */
  values: Record<KeyedChannel, number> | null;
  onPick: (name: string | null) => void;
  /** Wanted values; `local` while dragging (the drag's end is the undo step). */
  onEdit: (want: Partial<Record<KeyedChannel, number>>, local: boolean) => void;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<{
    start: Pt;
    origin: Pt;
    from: Record<KeyedChannel, number>;
    parentAngle: number;
    axis: Axis;
    last: Partial<Record<KeyedChannel, number>>;
  } | null>(null);
  const [hover, setHover] = useState(-1);
  const joints = rig.data.joints;
  const screen = (e: React.PointerEvent): Pt => {
    const r = svg.current?.getBoundingClientRect();
    return [e.clientX - (r?.left ?? 0), e.clientY - (r?.top ?? 0)];
  };
  /** The part whose bone is nearest the point (in CSS px), if near enough. */
  const pick = (p: Pt): number => {
    let best = -1;
    let dist = PICK;
    joints.forEach((_, i) => {
      if (!rig.active[i]) return;
      const d = toSegment(p, api.toScreen(rig.origin(i)), api.toScreen(rig.tip(i)));
      if (d < dist) {
        dist = d;
        best = i;
      }
    });
    return best;
  };
  const want = (p: Pt): Partial<Record<KeyedChannel, number>> => {
    const d = drag.current;
    if (!d) return {};
    const at = api.toRig(p[0], p[1]);
    const from = api.toRig(d.start[0], d.start[1]);
    if (tool === "rotate") {
      const a0 = Math.atan2(from[1] - d.origin[1], from[0] - d.origin[0]);
      const a1 = Math.atan2(at[1] - d.origin[1], at[0] - d.origin[0]);
      return { rotate: Math.round((d.from.rotate + ((a1 - a0) * 180) / Math.PI) * 10) / 10 };
    }
    if (tool === "shear") {
      const a0 = Math.atan2(from[1] - d.origin[1], from[0] - d.origin[0]);
      const a1 = Math.atan2(at[1] - d.origin[1], at[0] - d.origin[0]);
      const ch = d.axis === "y" ? "shearY" : "shearX";
      return { [ch]: Math.round((d.from[ch] + ((a1 - a0) * 180) / Math.PI) * 10) / 10 };
    }
    if (tool === "move") {
      // The pointer's travel, turned into the parent's space.
      const dx = at[0] - from[0];
      const dy = at[1] - from[1];
      const c = Math.cos((-d.parentAngle * Math.PI) / 180);
      const s = Math.sin((-d.parentAngle * Math.PI) / 180);
      const x = Math.round((d.from.x + dx * c - dy * s) * 10) / 10;
      const y = Math.round((d.from.y + dx * s + dy * c) * 10) / 10;
      return d.axis === "x" ? { x } : d.axis === "y" ? { y } : { x, y };
    }
    const r0 = Math.hypot(from[0] - d.origin[0], from[1] - d.origin[1]) || 1;
    const k = Math.max(0.05, Math.hypot(at[0] - d.origin[0], at[1] - d.origin[1]) / r0);
    const scaleX = Math.round(d.from.scaleX * k * 1000) / 1000;
    const scaleY = Math.round(d.from.scaleY * k * 1000) / 1000;
    return d.axis === "x" ? { scaleX } : d.axis === "y" ? { scaleY } : { scaleX, scaleY };
  };

  const sel = selected >= 0 ? selected : null;
  const o = sel !== null ? api.toScreen(rig.origin(sel)) : null;
  const t = sel !== null ? api.toScreen(rig.tip(sel)) : null;
  const ring = o && t ? Math.max(28, Math.min(90, Math.hypot(t[0] - o[0], t[1] - o[1]) * 0.6)) : 0;
  // The axis handles: Move uses the parent's axes (where x and y live), Size and Shear the part's.
  const space = sel === null ? -1 : tool === "move" ? (joints[sel]?.parent ?? -1) : sel;
  const axisEnd = (ax: "x" | "y"): Pt | null => {
    if (!o || sel === null || tool === "rotate") return null;
    const base = space >= 0 ? rig.origin(space) : ([0, 0] as Pt);
    const tip =
      space >= 0
        ? rig.toWorld(space, ax === "x" ? 10 : 0, ax === "y" ? 10 : 0)
        : ax === "x"
          ? [10, 0]
          : [0, 10];
    const u = unit(api.toScreen(base as Pt), api.toScreen(tip as Pt));
    const len = Math.max(44, ring);
    return [o[0] + u[0] * len, o[1] + u[1] * len];
  };
  const hx = axisEnd("x");
  const hy = axisEnd("y");
  const grabbed = (p: Pt): Axis => {
    if (hx && Math.hypot(p[0] - hx[0], p[1] - hx[1]) < GRAB) return "x";
    if (hy && Math.hypot(p[0] - hy[0], p[1] - hy[1]) < GRAB) return "y";
    return "both";
  };

  return (
    <svg
      ref={svg}
      className={cn(
        "absolute inset-0 h-full w-full",
        hover >= 0 && hover !== selected ? "cursor-pointer" : "cursor-crosshair",
      )}
      role="img"
      aria-label="Pick a part"
      onPointerDown={(e) => {
        if (e.button !== 0 || e.altKey) return;
        const p = screen(e);
        // Drag the picked part (on it, or inside its ring); click another part to pick it.
        const hit = pick(p);
        const axis = grabbed(p);
        const near = o !== null && Math.hypot(p[0] - o[0], p[1] - o[1]) < ring + 12;
        if (sel === null || (axis === "both" && hit !== sel && !(hit < 0 && near))) {
          onPick(hit >= 0 ? (joints[hit]?.name ?? null) : null);
          return;
        }
        const j = sel;
        if (!values) return;
        e.stopPropagation();
        (e.target as Element).setPointerCapture(e.pointerId);
        const parent = joints[j]?.parent ?? -1;
        drag.current = {
          start: p,
          origin: rig.origin(j),
          from: values,
          parentAngle: parent >= 0 ? rig.angle(parent) : 0,
          axis,
          last: {},
        };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) {
          const h = pick(screen(e));
          if (h !== hover) setHover(h);
          return;
        }
        if (e.buttons !== 1) return;
        d.last = want(screen(e));
        onEdit(d.last, true);
      }}
      onPointerLeave={() => setHover(-1)}
      onPointerUp={() => {
        const d = drag.current;
        drag.current = null;
        if (d && Object.keys(d.last).length) onEdit(d.last, false);
      }}
    >
      {/* Every bone (unless hidden): faint until hovered, so parts can be found without guessing. */}
      <g className="pointer-events-none">
        {joints.map((j, i) => {
          if (!rig.active[i] || i === sel || (!bones && i !== hover)) return null;
          const a = api.toScreen(rig.origin(i));
          const b = api.toScreen(rig.tip(i));
          const on = i === hover;
          const tint = on ? "fill-bone/70 stroke-bone" : "fill-bone/50 stroke-bone/90";
          return (
            <g key={j.name}>
              {Math.hypot(b[0] - a[0], b[1] - a[1]) > 3 ? (
                <path d={boneShape(a, b)} className={tint} strokeWidth={1} strokeLinejoin="round" />
              ) : null}
              <circle
                cx={a[0]}
                cy={a[1]}
                r={on ? 7 : 6}
                className={on ? "fill-none stroke-bone" : "fill-none stroke-bone/80"}
                strokeWidth={1.5}
              />
            </g>
          );
        })}
        {hover >= 0 && hover !== sel ? (
          <text
            x={api.toScreen(rig.origin(hover))[0] + 10}
            y={api.toScreen(rig.origin(hover))[1] - 10}
            className="fill-fg/80 text-xs"
            style={{ paintOrder: "stroke", stroke: "var(--bg)", strokeWidth: 3 }}
          >
            {partName(joints[hover]?.name ?? "")}
          </text>
        ) : null}
      </g>
      {o && t && sel !== null ? (
        <g className="pointer-events-none">
          {Math.hypot(t[0] - o[0], t[1] - o[1]) > 3 ? (
            <path
              d={boneShape(o, t)}
              className="fill-bone-picked/80 stroke-bone-picked"
              strokeWidth={1.5}
              strokeLinejoin="round"
            />
          ) : null}
          <circle
            cx={o[0]}
            cy={o[1]}
            r={8}
            className="fill-none stroke-bone-picked"
            strokeWidth={2}
          />
          {tool === "rotate" ? (
            <circle
              cx={o[0]}
              cy={o[1]}
              r={ring}
              className="fill-none stroke-bone-picked/60"
              strokeWidth={1.5}
              strokeDasharray="4 4"
            />
          ) : null}
          {hx && hy
            ? (
                [
                  ["x", hx, "stroke-bad", "fill-bad"],
                  ["y", hy, "stroke-ok", "fill-ok"],
                ] as const
              ).map(([ax, end, line, fill]) => (
                <g key={ax}>
                  <line
                    x1={o[0]}
                    y1={o[1]}
                    x2={end[0]}
                    y2={end[1]}
                    className={line}
                    strokeWidth={2}
                  />
                  {tool === "move" ? (
                    <path d={arrowHead(o, end)} className={fill} />
                  ) : tool === "scale" ? (
                    <rect
                      x={end[0] - 5}
                      y={end[1] - 5}
                      width={10}
                      height={10}
                      rx={1.5}
                      className={fill}
                    />
                  ) : (
                    <circle
                      cx={end[0]}
                      cy={end[1]}
                      r={5}
                      className={cn(fill, "stroke-bg")}
                      strokeWidth={1.5}
                    />
                  )}
                </g>
              ))
            : null}
          {tool === "move" ? (
            <rect
              x={o[0] - 7}
              y={o[1] - 7}
              width={14}
              height={14}
              rx={2}
              className="fill-bone-picked/25 stroke-bone-picked"
              strokeWidth={1.5}
            />
          ) : null}
          <text
            x={o[0] + 10}
            y={o[1] - 10}
            className="fill-fg text-xs"
            style={{ paintOrder: "stroke", stroke: "var(--bg)", strokeWidth: 3 }}
          >
            {partName(joints[sel]?.name ?? "")}
          </text>
        </g>
      ) : null}
    </svg>
  );
}
