import { toast } from "sonner";
import type { ClipEffect } from "@/generated/ClipEffect";
import type { EditClip } from "@/generated/EditClip";
import type { EditOp } from "@/generated/EditOp";
import { Button, IconButton, InspectorSection, Menu, SliderField, Switch } from "@/kit";
import { ArrowDown, ArrowUp, Plus, Trash2, Upload } from "@/kit/icons";
import { all, defaults, effectDef, GROUPS, MAX_EFFECTS, paramValues } from "../engine/effects";
import type { EffectDef, EffectParam } from "../engine/effects/types";
import { importFile } from "../Library";
import { useEditor, useSlide } from "./context";
import { KeyToggle, useShown } from "./Keys";
import { localAt, setKeyOp } from "./keyframes";

/*
 * The picked clip's effects (plan `studio-video`, Phase 6): each one's settings, on/off, order and
 * removal, and Add for any effect plugin. Settings change through one `set effects` op, so the
 * order stays and a slider drag is one undo step.
 */

/** A free effect id on a clip for a kind (`blur`, `blur-2`, …). */
export function freeEffectId(clip: EditClip, kind: string): string {
  const used = new Set(clip.effects.map((e) => e.id));
  if (!used.has(kind)) return kind;
  let n = 2;
  while (used.has(`${kind}-${n}`)) n++;
  return `${kind}-${n}`;
}

/** Ops that put `effects` on a clip as a whole (keeps their order). */
export const effectsOps = (clip: EditClip, effects: ClipEffect[]): EditOp[] => [
  { op: "set", clip: clip.id, path: "effects", value: effects },
];

/** Ops adding an effect (with its defaults) to a clip. */
export function addEffectOps(clip: EditClip, def: EffectDef, file?: string): EditOp[] {
  const effect: ClipEffect = {
    id: freeEffectId(clip, def.id),
    kind: def.id,
    on: true,
    params: defaults(def),
    ...(file ? { file } : {}),
  };
  return [{ op: "addEffect", clip: clip.id, effect }];
}

/** Asks for a `.cube` file and brings it into Studio; answers its path. */
export function pickCube(project: string): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".cube";
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      importFile(project, f).then(resolve, (e: Error) => {
        toast.error(e.message);
        resolve(null);
      });
    };
    input.click();
  });
}

const shown = (p: EffectParam, v: number) =>
  p.percent ? Math.round(v * 100) : Math.round(v / (p.step ?? 0.01)) * (p.step ?? 0.01);

export function EffectStack({ clip }: { clip: EditClip }) {
  const ed = useEditor();
  const full = clip.effects.length >= MAX_EFFECTS;

  const replace = (i: number, e: ClipEffect) =>
    effectsOps(
      clip,
      clip.effects.map((x, k) => (k === i ? e : x)),
    );
  const move = (i: number, by: number) => {
    const list = [...clip.effects];
    const [e] = list.splice(i, 1);
    if (!e) return;
    list.splice(Math.max(0, Math.min(list.length, i + by)), 0, e);
    ed.apply(effectsOps(clip, list));
  };
  const add = async (def: EffectDef) => {
    const file = def.lut ? await pickCube(ed.project) : undefined;
    if (def.lut && !file) return;
    ed.apply(addEffectOps(clip, def, file ?? undefined));
  };

  return (
    <InspectorSection
      title="Effects"
      meta={
        <Menu
          trigger={
            <Button size="sm" variant="ghost" icon={Plus} disabled={full}>
              Add
            </Button>
          }
          items={GROUPS.flatMap((g, gi) => [
            ...(gi ? (["separator"] as const) : []),
            ...all()
              .filter((d) => d.group === g.id)
              .map((d) => ({ label: d.name, onSelect: () => void add(d) })),
          ])}
        />
      }
    >
      {clip.effects.length === 0 ? (
        <p className="text-faint text-xs">
          None yet. Add one here or from the effects shelf on the left.
        </p>
      ) : (
        <div className="grid gap-3">
          {clip.effects.map((e, i) => {
            const def = effectDef(e.kind);
            const values = def ? paramValues(def, e.params) : [];
            return (
              <div key={e.id} className="grid gap-1.5">
                <div className="flex items-center gap-1.5">
                  <Switch
                    checked={e.on}
                    onChange={(on) => ed.apply(replace(i, { ...e, on }))}
                    label={`${def?.name ?? e.kind} on`}
                  />
                  <span className="min-w-0 flex-1 truncate text-fg text-xs">
                    {def?.name ?? `${e.kind} (not in this version)`}
                  </span>
                  <IconButton
                    icon={ArrowUp}
                    label="Earlier"
                    size="sm"
                    disabled={i === 0}
                    onClick={() => move(i, -1)}
                  />
                  <IconButton
                    icon={ArrowDown}
                    label="Later"
                    size="sm"
                    disabled={i === clip.effects.length - 1}
                    onClick={() => move(i, 1)}
                  />
                  <IconButton
                    icon={Trash2}
                    label="Remove"
                    size="sm"
                    onClick={() => ed.apply([{ op: "removeEffect", clip: clip.id, effect: e.id }])}
                  />
                </div>
                {def?.lut ? (
                  <div className="flex items-center gap-2 text-2xs text-muted">
                    <span className="min-w-0 flex-1 truncate">
                      {e.file?.split("/").pop() ?? "No table picked"}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={Upload}
                      onClick={() =>
                        void pickCube(ed.project).then(
                          (path) => path && ed.apply(replace(i, { ...e, file: path })),
                        )
                      }
                    >
                      Pick .cube
                    </Button>
                  </div>
                ) : null}
                {def && e.on
                  ? def.params.map((p, k) => (
                      <ParamRow
                        key={p.id}
                        clip={clip}
                        effect={e}
                        def={def}
                        param={p}
                        value={values[k] as number}
                        ops={(v) => replace(i, { ...e, params: { ...e.params, [p.id]: v } })}
                      />
                    ))
                  : null}
              </div>
            );
          })}
        </div>
      )}
    </InspectorSection>
  );
}

/** One effect setting: its slider (its value at the playhead when keyed) and ◆ (pro tools). */
function ParamRow({
  clip,
  effect,
  def,
  param: p,
  value,
  ops,
}: {
  clip: EditClip;
  effect: ClipEffect;
  def: EffectDef;
  param: EffectParam;
  value: number;
  ops: (value: number) => EditOp[];
}) {
  const ed = useEditor();
  const slide = useSlide();
  const prop = `effects.${effect.id}.${p.id}`;
  const v = useShown(clip, prop, value);
  const toValue = (s: number) => (p.percent ? s / 100 : s);
  // Keyed: the slider sets the key at the playhead; else the plain setting.
  const op = (s: number): EditOp[] =>
    clip.keyframes[prop]?.length
      ? [
          setKeyOp(
            clip,
            prop,
            localAt(clip, ed.engine?.time ?? 0),
            toValue(s),
            1e6 / ed.doc.settings.fps,
          ),
        ]
      : ops(toValue(s));
  return (
    <div className="grid grid-cols-[84px_1fr] items-center gap-2">
      <span className="truncate text-2xs text-muted" title={p.name}>
        {p.name}
        <KeyToggle clip={clip} prop={prop} />
      </span>
      <SliderField
        label={`${def.name} ${p.name}`}
        value={shown(p, v)}
        min={p.percent ? Math.round(p.min * 100) : p.min}
        max={p.percent ? Math.round(p.max * 100) : p.max}
        step={p.percent ? 1 : (p.step ?? 0.01)}
        onChange={(s) => slide.change(op(s))}
        onCommit={(s) => slide.commit(op(s))}
      />
    </div>
  );
}
