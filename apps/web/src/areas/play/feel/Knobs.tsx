import type { FeelKnobs, NumberStyle } from "@mosim/runtime";
import { readKnobs } from "@mosim/runtime";
import { Fragment } from "react";
import { toast } from "sonner";
import { useDirection } from "@/data/project";
import { Button, PropGrid, PropLabel, Segmented } from "@/kit";
import { RotateCcw } from "@/kit/icons";
import { KNOBS, NUMBER_STYLES } from "./knobSpecs";
import { SliderField } from "./LayerPanel";

export const PROFILE_FILE = "feel/profile.json";

/** The profile file's content when it doesn't exist yet. */
export function newProfile(k: FeelKnobs): Record<string, unknown> {
  return { $schema: "https://mosim.dev/schema/feel-profile.json", ...k };
}

/**
 * Global feel knobs (doc 08): juice, shake scale, hit-stop scale, number style. Saved to
 * `.mosim/content/feel/profile.json`; the runtime scales every sequence by them, no file edits.
 */
export function KnobsPanel({
  profile,
  exists,
  save,
}: {
  profile: unknown;
  /** Whether `feel/profile.json` exists (edits need it). */
  exists: boolean;
  save: (key: keyof FeelKnobs | null, value: unknown, group?: string) => Promise<void>;
}) {
  const knobs = readKnobs(profile as never);
  const direction = useDirection();
  const card = direction?.cards.find((c) => c.id === "feel");
  const profileLines = (card?.body ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .slice(0, 4);
  const set = (key: keyof FeelKnobs, value: unknown, group?: string) =>
    save(key, value, group).catch((e: Error) => toast.error(e.message));

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
      <PropGrid>
        {KNOBS.map((k) => (
          <Fragment key={k.key}>
            <PropLabel own={exists && knobs[k.key] !== 1} title={k.hint}>
              {k.label.replace(" scale", "")}
            </PropLabel>
            <SliderField
              label={k.key}
              value={knobs[k.key]}
              min={k.min}
              max={k.max}
              step={0.05}
              onChange={(v, g) => void set(k.key, v, g)}
            />
          </Fragment>
        ))}
        <PropLabel title={NUMBER_STYLES.find((s) => s.value === knobs.number)?.hint}>
          Numbers
        </PropLabel>
        <Segmented
          size="sm"
          label="Number style"
          value={knobs.number}
          onChange={(v: NumberStyle) => void set("number", v)}
          options={NUMBER_STYLES.map((s) => ({ value: s.value, label: s.label, hint: s.hint }))}
        />
      </PropGrid>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="ghost"
          icon={RotateCcw}
          onClick={() => void save(null, null).catch((e: Error) => toast.error(e.message))}
        >
          Reset to 1×
        </Button>
        <span className="min-w-0 truncate font-mono text-2xs text-faint">
          {exists
            ? ".mosim/content/feel/profile.json"
            : "Saving creates .mosim/content/feel/profile.json"}
        </span>
      </div>
      {profileLines.length > 0 ? (
        <div className="grid gap-1 rounded-[var(--radius-control)] bg-surface-2 px-3 py-2">
          <p className="text-2xs font-semibold tracking-wide text-faint uppercase">
            Feel card says
          </p>
          {profileLines.map((l) => (
            <p key={l} className="text-xs text-muted">
              {l.replace(/^[-*]\s*/, "")}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
