import type { Json, JsonObject, PatchOp, Rect } from "@mosim/runtime";
import {
  applyToActorOps,
  isOverridden,
  nodeValue,
  pointerSegment,
  resolveValue,
  revertOps,
  setOverrideOps,
  uiScale,
} from "@mosim/runtime";
import { type ReactNode, useEffect, useState } from "react";
import { Button, IconButton, Input, InspectorSection, NumberField, Select, Switch } from "@/kit";
import { ExternalLink, Play, RotateCcw, Upload } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { nodeAt, patchContent, useContentFile, useFileOf } from "./link";
import { RectPanel, SafeAreaRow } from "./RectPanel";

const NONE = "__none";

/** Select with an empty "none" choice (Radix items can't have an empty value). */
function Sel(props: {
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  label: string;
  size?: "sm" | "md";
}) {
  return (
    <Select
      size={props.size ?? "sm"}
      label={props.label}
      value={props.value || NONE}
      onChange={(v) => props.onChange(v === NONE ? "" : v)}
      options={props.options.map((o) => ({ ...o, value: o.value || NONE }))}
    />
  );
}

function TextField({
  value,
  onCommit,
  label,
  mono,
}: {
  value: string;
  onCommit: (v: string) => void;
  label: string;
  mono?: boolean;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Input
      aria-label={label}
      mono={mono ?? false}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setDraft(value);
      }}
      className="h-6 text-xs"
    />
  );
}

function Field({ label, children, bold }: { label: string; children: ReactNode; bold?: boolean }) {
  return (
    <div className="grid grid-cols-[72px_1fr] items-center gap-2">
      <span className={cn("truncate text-xs text-muted", bold && "font-semibold text-fg")}>
        {label}
      </span>
      <div className="flex min-w-0 items-center gap-1">{children}</div>
    </div>
  );
}

const nums = (v: Json | undefined, n: number, fallback: number[]): number[] =>
  Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number")
    ? (v as number[])
    : fallback;

function keysOf(o: Json | undefined): string[] {
  return o && typeof o === "object" && !Array.isArray(o)
    ? Object.keys(o).filter((k) => !k.startsWith("$"))
    : [];
}

export interface InspectorProps {
  project: string;
  /** Content file and pointer of the node. */
  file: string;
  pointer: string;
  /** Node id in the link tree, for moments and rects. */
  id: string;
  name: string;
  tokens: JsonObject | undefined;
  slices: JsonObject | undefined;
  moments: string[];
  /** Rects from the link (canvas px), to keep a node in place when its anchor changes. */
  rect?: Rect | undefined;
  parentRect?: Rect | undefined;
  /** Canvas size and design, for the UI scale. */
  canvas: { w: number; h: number };
  design: { width: number; height: number; match: number };
  layers: string[];
  onPreviewMoment: (moment: string) => void;
  onOpenActor: (ref: string) => void;
}

/** Generated from the node: Rect or Transform, the type's props, Bind, Repeat, actor props. */
export function Inspector(p: InspectorProps) {
  const file = useContentFile(p.file);
  const node = nodeAt(file, p.pointer);
  const actorRef = typeof node?.actor === "string" ? node.actor : undefined;
  const fileOf = useFileOf();
  const actorFile = actorRef
    ? actorRef.startsWith("kit/")
      ? fileOf("component", actorRef.slice(4))
      : fileOf("actor", actorRef)
    : null;
  const actor = useContentFile(actorFile);
  const [moment, setMoment] = useState<string>("");

  if (!node) return <p className="text-xs text-faint">This node isn't in its file any more.</p>;

  const patch = (ops: PatchOp[], label: string, group?: string) =>
    void patchContent(p.project, p.file, ops, label, group, true).catch(() => undefined);
  const set = (path: string, value: Json | undefined, label = `Set ${path}`) => {
    const full = `${p.pointer}/${path.split("/").map(pointerSegment).join("/")}`;
    const exists = path
      .split("/")
      .reduce<Json | undefined>(
        (v, k) => (v && typeof v === "object" ? (v as JsonObject)[k] : undefined),
        node,
      );
    if (value === undefined || value === "") {
      if (exists !== undefined) patch([{ op: "remove", path: full }], label);
      return;
    }
    // Parent objects (rect, transform) are created when missing.
    const [head, ...rest] = path.split("/");
    if (rest.length > 0 && head && node[head] === undefined) {
      patch(
        [
          { op: "add", path: `${p.pointer}/${pointerSegment(head)}`, value: {} },
          { op: "add", path: full, value },
        ],
        label,
        `${p.file}${full}`,
      );
      return;
    }
    patch([{ op: "add", path: full, value }], label, `${p.file}${full}`);
  };

  const type = typeof node.type === "string" ? node.type : actorRef ? "actor" : "group";
  const isUi =
    p.file.startsWith("ui/") ||
    p.file.startsWith("kit/") ||
    p.file.endsWith(".screen.json") ||
    node.rect !== undefined;
  const rect = (node.rect ?? {}) as JsonObject;
  const s = uiScale(p.design, p.canvas.w, p.canvas.h) || 1;
  const toDesign = (r: Rect | undefined) => r && { x: r.x / s, y: r.y / s, w: r.w / s, h: r.h / s };
  // An actor instance (doc 25 C2): shown values walk instance → actor; what it sets itself is bold,
  // with Revert and Apply to actor.
  const instance = actorRef !== undefined && !isUi;
  const actorRoot =
    actor?.root && typeof actor.root === "object" && !Array.isArray(actor.root)
      ? (actor.root as JsonObject)
      : undefined;
  const lookup = (ref: string) => (ref === actorRef ? actorRoot : undefined);
  const tr: JsonObject = instance
    ? Object.fromEntries(
        ["pos", "rot", "scale"].flatMap((k) => {
          const v = resolveValue(node, k, lookup);
          return v === undefined ? [] : [[k, v]];
        }),
      )
    : ((node.transform ?? {}) as JsonObject);
  const own = (key: string) => instance && isOverridden(node, key);
  /** Sets a value: on an instance it becomes its own (one patch, one undo step). */
  const setOwn = (key: string, path: string, value: Json | undefined, label: string) => {
    if (!instance) {
      set(path, value, label);
      return;
    }
    if (value === undefined) {
      patch(revertOps(p.pointer, node, key), label);
      return;
    }
    patch(setOverrideOps(p.pointer, node, key, value), label, `${p.file}${p.pointer}/${key}`);
  };
  const overrideActions = (key: string) =>
    own(key) ? (
      <>
        <IconButton
          size="sm"
          icon={RotateCcw}
          label="Revert to the actor's value"
          onClick={() => patch(revertOps(p.pointer, node, key), `Revert ${key}`)}
        />
        <IconButton
          size="sm"
          icon={Upload}
          label="Apply to actor (changes every instance)"
          onClick={() => {
            const value = nodeValue(node, key);
            if (!actorFile || !actorRoot || value === undefined) return;
            const group = `apply-${key}-${Date.now().toString(36)}`;
            void patchContent(
              p.project,
              actorFile,
              applyToActorOps(actorRoot, key, value),
              `Apply ${key} to actor`,
              group,
              true,
            ).then(() => patch(revertOps(p.pointer, node, key), `Apply ${key}`, group));
          }}
        />
      </>
    ) : null;
  const textStyles = keysOf(p.tokens?.text);
  const colors = keysOf(p.tokens?.color);
  const sliceNames = keysOf(p.slices);
  const str = (k: string) => (typeof node[k] === "string" ? (node[k] as string) : "");
  const opt = (list: string[], none = "—") => [
    { value: "", label: none },
    ...list.map((v) => ({ value: v, label: v })),
  ];

  return (
    <div className="grid">
      <div className="grid gap-2 border-b border-line p-3">
        <div className="flex items-center gap-2">
          <TextField label="Name" value={str("name")} onCommit={(v) => set("name", v, "Rename")} />
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-faint">{actorRef ? "Instance of" : "Type"}</span>
          <span className="rounded-[var(--radius-small)] border border-line-2 bg-surface-2 px-1.5 font-mono text-2xs text-muted">
            {actorRef ? `actor:${actorRef}` : type}
          </span>
        </div>
      </div>

      {isUi ? (
        <RectPanel
          rect={rect}
          live={toDesign(p.rect)}
          parent={toDesign(p.parentRect)}
          onChange={(next, label) =>
            patch([{ op: "add", path: `${p.pointer}/rect`, value: next }], label)
          }
          extra={
            <SafeAreaRow
              on={rect.safe === true}
              onChange={(v) => set("rect/safe", v || undefined, "Safe area")}
            />
          }
        />
      ) : (
        <InspectorSection title="Transform">
          <div className="grid gap-2">
            <Field label="Position" bold={own("pos")}>
              {[0, 1].map((i) => (
                <NumberField
                  key={i}
                  label={i ? "Y" : "X"}
                  labelClassName={i ? "text-axis-y" : "text-axis-x"}
                  value={nums(tr.pos, 2, [0, 0])[i] ?? 0}
                  onCommit={(v) => {
                    const o = [...nums(tr.pos, 2, [0, 0])];
                    o[i] = v;
                    setOwn("pos", "transform/pos", o, "Move");
                  }}
                />
              ))}
              {overrideActions("pos")}
            </Field>
            <Field label="Rotation" bold={own("rot")}>
              <NumberField
                label="deg"
                suffix="°"
                value={typeof tr.rot === "number" ? tr.rot : 0}
                onCommit={(v) =>
                  setOwn("rot", "transform/rot", instance ? v : v || undefined, "Rotate")
                }
              />
              {overrideActions("rot")}
            </Field>
            <Field label="Scale" bold={own("scale")}>
              {[0, 1].map((i) => (
                <NumberField
                  key={i}
                  label={i ? "Y" : "X"}
                  labelClassName={i ? "text-axis-y" : "text-axis-x"}
                  step={0.05}
                  value={
                    typeof tr.scale === "number" ? tr.scale : (nums(tr.scale, 2, [1, 1])[i] ?? 1)
                  }
                  onCommit={(v) => {
                    const o =
                      typeof tr.scale === "number"
                        ? [tr.scale, tr.scale]
                        : [...nums(tr.scale, 2, [1, 1])];
                    o[i] = v;
                    setOwn("scale", "transform/scale", o, "Scale");
                  }}
                />
              ))}
              {overrideActions("scale")}
            </Field>
            {p.layers.length > 0 &&
            p.file.startsWith("scenes/") &&
            /^\/root\/children\/\d+$/.test(p.pointer) ? (
              <Field label="Layer">
                <Sel
                  size="sm"
                  label="Layer"
                  value={str("layer")}
                  onChange={(v) => set("layer", v || undefined, "Layer")}
                  options={opt(p.layers)}
                />
              </Field>
            ) : null}
          </div>
        </InspectorSection>
      )}

      {type === "text" ? (
        <InspectorSection title="Text">
          <div className="grid gap-2">
            <Field label="Style">
              <Sel
                size="sm"
                label="Style"
                value={str("style")}
                onChange={(v) => set("style", v || undefined, "Text style")}
                options={opt(textStyles)}
              />
            </Field>
            <Field label="Text">
              <TextField
                label="Text"
                value={str("text")}
                onCommit={(v) => set("text", v, "Text")}
              />
            </Field>
            <Field label="Fit">
              <Sel
                size="sm"
                label="Fit"
                value={str("fit")}
                onChange={(v) => set("fit", v || undefined, "Text fit")}
                options={opt(["shrink"], "none")}
              />
            </Field>
            <Field label="Overflow">
              <Sel
                size="sm"
                label="Overflow"
                value={str("overflow")}
                onChange={(v) => set("overflow", v || undefined, "Overflow")}
                options={opt(["wrap", "ellipsis"], "clip")}
              />
            </Field>
          </div>
        </InspectorSection>
      ) : null}
      {type === "slice" ? (
        <InspectorSection title="Slice">
          <Field label="Slice">
            <Sel
              size="sm"
              label="Slice"
              value={str("slice")}
              onChange={(v) => set("slice", v || undefined, "Slice")}
              options={opt(sliceNames)}
            />
          </Field>
        </InspectorSection>
      ) : null}
      {type === "sprite" ? (
        <InspectorSection title="Sprite">
          <Field label="Image">
            <TextField
              mono
              label="Image"
              value={str("image")}
              onCommit={(v) => set("image", v, "Image")}
            />
          </Field>
        </InspectorSection>
      ) : null}
      {type === "shape" ? (
        <InspectorSection title="Shape">
          <div className="grid gap-2">
            <Field label="Shape">
              <Sel
                size="sm"
                label="Shape"
                value={str("shape")}
                onChange={(v) => set("shape", v || undefined, "Shape")}
                options={opt(["rect", "rounded", "circle"])}
              />
            </Field>
            <Field label="Fill">
              <Sel
                size="sm"
                label="Fill"
                value={colors.includes(str("fill")) ? str("fill") : ""}
                onChange={(v) => set("fill", v || undefined, "Fill")}
                options={opt(colors, str("fill") || "—")}
              />
            </Field>
            <Field label="Stroke">
              <Sel
                size="sm"
                label="Stroke"
                value={colors.includes(str("stroke")) ? str("stroke") : ""}
                onChange={(v) => set("stroke", v || undefined, "Stroke")}
                options={opt(colors, str("stroke") || "—")}
              />
            </Field>
          </div>
        </InspectorSection>
      ) : null}
      {type === "stack" ? (
        <InspectorSection title="Stack">
          <div className="grid gap-2">
            <Field label="Direction">
              <Sel
                size="sm"
                label="Direction"
                value={str("dir") || "column"}
                onChange={(v) => set("dir", v, "Stack direction")}
                options={["row", "column", "grid"].map((v) => ({ value: v, label: v }))}
              />
            </Field>
            <Field label="Gap">
              <NumberField
                label="gap"
                min={0}
                value={typeof node.gap === "number" ? node.gap : 0}
                onCommit={(v) => set("gap", v, "Gap")}
              />
            </Field>
            <Field label="Align">
              <Sel
                size="sm"
                label="Align"
                value={str("align")}
                onChange={(v) => set("align", v || undefined, "Align")}
                options={opt(["start", "center", "end", "stretch"])}
              />
            </Field>
            <Field label="Justify">
              <Sel
                size="sm"
                label="Justify"
                value={str("justify")}
                onChange={(v) => set("justify", v || undefined, "Justify")}
                options={opt(["start", "center", "end", "between"])}
              />
            </Field>
            <Field label="Wrap">
              <Switch
                label="Wrap"
                checked={node.wrap === true}
                onChange={(v) => set("wrap", v || undefined, "Wrap")}
              />
            </Field>
          </div>
        </InspectorSection>
      ) : null}

      <InspectorSection title="Bind">
        <div className="grid gap-2">
          <Field label="Bind">
            <TextField
              mono
              label="Bind"
              value={str("bind")}
              onCommit={(v) => set("bind", v, "Bind")}
            />
          </Field>
          <Field label="Visible">
            <TextField
              mono
              label="Visible"
              value={
                typeof node.visible === "string"
                  ? node.visible
                  : node.visible === false
                    ? "false"
                    : ""
              }
              onCommit={(v) =>
                set("visible", v === "false" ? false : v === "true" ? undefined : v, "Visible")
              }
            />
          </Field>
        </div>
      </InspectorSection>

      {type === "stack" || node.repeat ? (
        <InspectorSection title="Repeat">
          <div className="grid gap-2">
            <Field label="Each">
              <TextField
                mono
                label="Each"
                value={String((node.repeat as JsonObject | undefined)?.each ?? "")}
                onCommit={(v) => set("repeat/each", v, "Repeat")}
              />
            </Field>
            <Field label="Actor">
              <TextField
                mono
                label="Actor"
                value={String((node.repeat as JsonObject | undefined)?.actor ?? "")}
                onCommit={(v) => set("repeat/actor", v, "Repeat actor")}
              />
            </Field>
          </div>
        </InspectorSection>
      ) : null}

      {actorRef ? (
        <InspectorSection
          title="Actor"
          actions={
            <Button
              size="sm"
              variant="ghost"
              icon={ExternalLink}
              onClick={() =>
                p.onOpenActor(
                  actorRef.startsWith("kit/")
                    ? `component:${actorRef.slice(4)}`
                    : `actor:${actorRef}`,
                )
              }
            >
              Open
            </Button>
          }
        >
          <div className="grid gap-2">
            <p className="font-mono text-xs text-muted">{actorRef}</p>
            {instance ? (
              <>
                <Field label="Tint" bold={own("tint")}>
                  <Sel
                    size="sm"
                    label="Tint"
                    value={(() => {
                      const v = resolveValue(node, "tint", lookup);
                      return typeof v === "string" && colors.includes(v) ? v : "";
                    })()}
                    onChange={(v) => setOwn("tint", "tint", v || undefined, "Tint")}
                    options={opt(colors, "none")}
                  />
                  {overrideActions("tint")}
                </Field>
                <Field label="Alpha" bold={own("alpha")}>
                  <NumberField
                    label="alpha"
                    min={0}
                    max={1}
                    step={0.05}
                    value={(() => {
                      const v = resolveValue(node, "alpha", lookup);
                      return typeof v === "number" ? v : 1;
                    })()}
                    onCommit={(v) => setOwn("alpha", "alpha", v, "Alpha")}
                  />
                  {overrideActions("alpha")}
                </Field>
              </>
            ) : null}
            {keysOf(actor?.props).map((k) => {
              const decl = ((actor?.props ?? {}) as JsonObject)[k] as JsonObject | undefined;
              const overrides = (node.props ?? {}) as JsonObject;
              const overridden = overrides[k] !== undefined;
              const value = overridden ? overrides[k] : decl?.default;
              const commit = (v: Json) => set(`props/${k}`, v, `Override ${k}`);
              return (
                <Field key={k} label={k} bold={overridden}>
                  {typeof value === "number" || decl?.type === "number" ? (
                    <NumberField
                      label={k}
                      value={typeof value === "number" ? value : 0}
                      onCommit={commit}
                    />
                  ) : (
                    <TextField
                      label={k}
                      value={value === undefined ? "" : String(value)}
                      onCommit={commit}
                    />
                  )}
                  {overridden ? (
                    <>
                      <IconButton
                        size="sm"
                        icon={RotateCcw}
                        label="Revert to the actor's value"
                        onClick={() => set(`props/${k}`, undefined, `Revert ${k}`)}
                      />
                      <IconButton
                        size="sm"
                        icon={Upload}
                        label="Apply to actor (changes every instance)"
                        onClick={() => {
                          if (!actorFile) return;
                          void patchContent(
                            p.project,
                            actorFile,
                            [
                              {
                                op: "add",
                                path: `/props/${pointerSegment(k)}/default`,
                                value: value as Json,
                              },
                            ],
                            `Apply ${k} to actor`,
                            undefined,
                            true,
                          ).then(() => set(`props/${k}`, undefined, `Apply ${k}`));
                        }}
                      />
                    </>
                  ) : null}
                </Field>
              );
            })}
          </div>
        </InspectorSection>
      ) : null}

      {p.moments.length > 0 ? (
        <InspectorSection title="Moments">
          <div className="flex items-center gap-1">
            <Sel
              size="sm"
              label="Moment"
              value={moment}
              onChange={setMoment}
              options={opt(p.moments, "Pick a moment")}
            />
            <IconButton
              size="sm"
              icon={Play}
              label="Preview on this node"
              onClick={() => moment && p.onPreviewMoment(moment)}
            />
          </div>
        </InspectorSection>
      ) : null}
    </div>
  );
}
