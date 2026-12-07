import { computeLayout, fontStack, type JsonObject, type LaidNode } from "@mosim/runtime";
import { useMemo } from "react";
import type { Device } from "@/generated/Device";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";

export interface PreviewProps {
  project: string;
  root: JsonObject;
  state: JsonObject;
  tokens: JsonObject;
  slices: JsonObject;
  components: Record<string, JsonObject>;
  design: { width: number; height: number; match: number };
  device: Device;
  /** Where the game's images live (`project.json` assets.images). */
  imagesDir: string | undefined;
  issues: Set<string>;
  selected: string | null;
  onSelect: (trail: string | null) => void;
  /** Display height in CSS pixels; width follows the device's aspect. */
  height: number;
}

/** The UI scale on a device, in device pixels (doc 04). */
export function deviceScale(design: PreviewProps["design"], device: Device): number {
  const w = device.width * device.dpr;
  const h = device.height * device.dpr;
  const m = Math.min(1, Math.max(0, design.match));
  return (w / design.width) ** (1 - m) * (h / design.height) ** m;
}

function color(tokens: JsonObject, value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  if (value.startsWith("#")) return value;
  const c = (tokens.color as JsonObject | undefined)?.[value];
  return typeof c === "string" ? c : undefined;
}

/**
 * A schematic render of a layout on one device in one state: real anchors, safe area, token
 * text sizes and 9-slices from the kit. Lint issues outline their nodes; click selects.
 */
export function Preview(props: PreviewProps) {
  const { device, design } = props;
  const { root, state, tokens, components } = props;
  const { nodes, screen, safe } = useMemo(() => {
    const scale = deviceScale(design, device);
    const screen = {
      w: (device.width * device.dpr) / scale,
      h: (device.height * device.dpr) / scale,
    };
    const k = device.dpr / scale;
    const safe: [number, number, number, number] = [
      device.safe[0] * k,
      device.safe[1] * k,
      device.safe[2] * k,
      device.safe[3] * k,
    ];
    return {
      screen,
      safe,
      nodes: computeLayout({ root, state, tokens, components, screen, safe, scale }),
    };
  }, [root, state, tokens, components, device, design]);
  const fit = props.height / screen.h;
  const width = screen.w * fit;

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: clicking empty canvas clears the selection; the node list is the keyboard path
    <div
      className="relative shrink-0 overflow-hidden rounded-[18px] border-[6px] border-[#05060a] bg-[#101014] shadow-float"
      style={{ width: width + 12, height: props.height + 12 }}
      role="presentation"
      onClick={() => props.onSelect(null)}
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{ width: screen.w, height: screen.h, transform: `scale(${fit})` }}
      >
        {nodes.map((n) => (
          <NodeBox key={n.trail} n={n} {...props} />
        ))}
        {/* Safe area guides */}
        <div
          className="pointer-events-none absolute border-dashed border-[color-mix(in_srgb,var(--info)_45%,transparent)]"
          style={{
            left: safe[3],
            top: safe[0],
            right: safe[1],
            bottom: safe[2],
            borderTopWidth: safe[0] > 0 ? 2 / fit : 0,
            borderBottomWidth: safe[2] > 0 ? 2 / fit : 0,
          }}
        />
      </div>
    </div>
  );
}

function NodeBox({
  n,
  tokens,
  slices,
  project,
  imagesDir,
  issues,
  selected,
  onSelect,
}: { n: LaidNode } & PreviewProps) {
  if (!n.visible) return null;
  const node = n.node;
  const style: React.CSSProperties = {
    left: n.rect.x,
    top: n.rect.y,
    width: n.rect.w,
    height: n.rect.h,
  };
  const flagged = issues.has(n.trail);
  const isSelected = selected === n.trail;
  let body: React.ReactNode = null;
  let className = "absolute";

  switch (n.type) {
    case "shape": {
      style.background = color(tokens, node.fill) ?? "rgba(255,255,255,.06)";
      const stroke = color(tokens, node.stroke);
      if (stroke)
        style.boxShadow = `inset 0 0 0 ${typeof node.strokeWidth === "number" ? node.strokeWidth : 2}px ${stroke}`;
      style.borderRadius =
        node.shape === "circle" ? "50%" : typeof node.radius === "number" ? node.radius : 0;
      break;
    }
    case "slice": {
      const def =
        typeof node.slice === "string" ? (slices[node.slice] as JsonObject | undefined) : undefined;
      const insets = Array.isArray(def?.insets) ? (def.insets as number[]) : undefined;
      if (def && typeof def.image === "string" && insets && imagesDir) {
        const url = fileUrl(project, `${imagesDir}/${def.image}`);
        style.borderStyle = "solid";
        style.borderWidth = insets.map((i) => `${i}px`).join(" ");
        style.borderImage = `url("${url}") ${insets.join(" ")} fill / ${insets.map((i) => `${i}px`).join(" ")} stretch`;
      } else {
        style.background = "color-mix(in srgb, var(--accent) 18%, var(--bg-2))";
        style.borderRadius = 16;
        style.boxShadow = "inset 0 0 0 3px color-mix(in srgb, var(--accent) 45%, transparent)";
      }
      break;
    }
    case "sprite": {
      const image = typeof node.image === "string" ? node.image : undefined;
      body =
        image && imagesDir ? (
          <img
            src={fileUrl(project, `${imagesDir}/${image}`)}
            alt=""
            className="size-full object-contain"
            draggable={false}
          />
        ) : (
          <div className="checker size-full opacity-60" />
        );
      break;
    }
    case "text": {
      const s = ((tokens.text as JsonObject | undefined)?.[String(node.style ?? "")] ??
        {}) as JsonObject;
      const font =
        typeof s.font === "string"
          ? ((tokens.font as JsonObject | undefined)?.[s.font] as string | undefined)
          : undefined;
      const fill = color(tokens, s.color) ?? color(tokens, node.color) ?? "#fff";
      const strokeColor = color(tokens, s.strokeColor) ?? color(tokens, "outline");
      const strokeWidth = typeof s.stroke === "number" ? s.stroke : 0;
      // Lines come fitted from the runtime's layout engine, so the preview matches the game.
      className = "absolute flex items-center justify-center text-center";
      body = (
        <span
          className="block max-w-full whitespace-pre"
          style={{
            fontSize: n.fontSize,
            lineHeight: n.lineHeight,
            color: fill,
            fontFamily: fontStack(font, "var(--font-ui)"),
            WebkitTextStroke:
              strokeColor && strokeWidth ? `${strokeWidth}px ${strokeColor}` : undefined,
            paintOrder: "stroke fill",
          }}
        >
          {n.lines ? n.lines.join("\n") : n.text}
        </span>
      );
      break;
    }
    case "slot":
      className =
        "absolute grid place-items-center border-2 border-dashed border-[color-mix(in_srgb,var(--iris)_55%,transparent)] text-iris";
      body = <span style={{ fontSize: Math.min(28, n.rect.h / 2) }}>slot</span>;
      break;
    default:
      break;
  }

  return (
    // biome-ignore lint/a11y/useSemanticElements: positioned boxes on a canvas; the node list is the keyboard path
    <div
      className={cn(className, "cursor-default")}
      style={style}
      data-trail={n.trail}
      role="button"
      tabIndex={-1}
      aria-label={n.name}
      onKeyDown={(e) => {
        if (e.key === "Enter") onSelect(n.trail);
      }}
      onClick={(e) => {
        e.stopPropagation();
        onSelect(n.trail);
      }}
    >
      {body}
      {flagged || isSelected ? (
        <span
          aria-hidden
          className="pointer-events-none absolute -inset-1 rounded-[var(--radius-small)]"
          style={{
            boxShadow: `0 0 0 3px ${isSelected ? "var(--accent)" : "var(--bad)"}`,
            background:
              flagged && !isSelected
                ? "color-mix(in srgb, var(--bad) 12%, transparent)"
                : undefined,
          }}
        />
      ) : null}
    </div>
  );
}
