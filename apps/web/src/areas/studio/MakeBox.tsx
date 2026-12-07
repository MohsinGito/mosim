import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import { runJob } from "@/dock/ask";
import type { Media } from "@/generated/Media";
import { Card, Segmented, Select } from "@/kit";
import { AskBox, type Sent } from "../shared/AskBox";

type Kind = keyof Media;
type Sound = "sfx" | "music" | "voice";

const KINDS: { value: Kind; label: string }[] = [
  { value: "image", label: "Image" },
  { value: "video", label: "Video" },
  { value: "sound", label: "Sound" },
];

const SHAPES = [
  { value: "16:9", label: "Wide" },
  { value: "9:16", label: "Tall" },
  { value: "1:1", label: "Square" },
];

const SOUNDS: { value: Sound; label: string }[] = [
  { value: "sfx", label: "Effect" },
  { value: "music", label: "Music" },
  { value: "voice", label: "Voice" },
];

/** Lengths offered when the model doesn't list its own. */
const LENGTHS: Record<string, number[]> = {
  video: [4, 5, 6, 8, 10],
  sfx: [1, 2, 3, 5, 10],
  music: [15, 30, 60, 120],
};

/** A video can take many minutes; the core waits up to 30. */
const LONG_MS = 35 * 60_000;

const opts = (values: number[], unit: string) =>
  values.map((v) => ({ value: String(v), label: `${v} ${unit}` }));

/** A file name from the words: `blue-slime-hops-20261130-1645`. */
function outName(prompt: string) {
  const slug =
    prompt
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .split("-")
      .slice(0, 5)
      .join("-") || "made";
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `.mosim/studio/made/${slug}-${stamp}`;
}

/**
 * Studio's make box: words plus Image, Video or Sound. When Settings · Agent makes that kind
 * Direct and its key is there, Mosim calls the service now (`gen.run`, the same call as
 * `mosim gen`); otherwise an agent gets the job in the dock.
 */
export function MakeBox() {
  const project = useProjectId();
  const settings = useRpc("settings.get", {});
  const providers = useRpc("gen.providers", {});
  const keys = useRpc("keys.state", {});
  const [kind, setKind] = useState<Kind>("image");
  const [sound, setSound] = useState<Sound>("sfx");
  const [shape, setShape] = useState("16:9");
  const [seconds, setSeconds] = useState<Record<string, number>>({ video: 5, sfx: 2, music: 30 });
  const [count, setCount] = useState(1);

  const genKind = kind === "sound" ? sound : kind;
  const pick = settings.data?.media[kind];
  const provider = providers.data?.find((p) => p.id === pick?.provider);
  const keySet = keys.data?.keys.find((k) => k.name === provider?.key)?.set ?? false;
  const direct =
    pick?.way === "direct" && provider !== undefined && provider.kinds.includes(genKind) && keySet;
  const model = pick?.model || provider?.defaultModels[genKind] || "";
  const models = useRpc(
    "gen.models",
    { provider: provider?.id ?? "", kind: "video" },
    { enabled: direct && kind === "video", staleTime: 10 * 60_000, retry: false },
  );
  const listed = models.data?.find((m) => m.id === model)?.durations ?? [];
  const lengths = genKind === "video" && listed.length > 0 ? listed : (LENGTHS[genKind] ?? []);
  const length = lengths.includes(seconds[genKind] ?? 0) ? seconds[genKind] : lengths[0];
  const counts = genKind === "image" || genKind === "sfx";

  const note = direct
    ? `Made now with ${provider?.label}${model ? ` · ${model}` : ""}. Costs money.`
    : pick?.way === "direct"
      ? `No ${provider?.label ?? "service"} key yet, so an agent makes it. Add the key in Settings · Agent.`
      : "Set to Agent in Settings, so an agent makes it.";

  const describe = (prompt: string) => {
    const what =
      kind === "sound" ? (SOUNDS.find((s) => s.value === sound)?.label ?? "Sound") : kind;
    const bits = [
      kind !== "sound" ? `shape ${shape}` : null,
      length ? `${length} s` : null,
      counts && count > 1 ? `${count} versions` : null,
    ].filter(Boolean);
    return `Make ${what.toLowerCase()}: ${prompt.trim()}${bits.length ? ` (${bits.join(", ")})` : ""}. Save it in Studio under .mosim/studio/made/.`;
  };

  const make = async ({ message: prompt }: Sent) => {
    if (!project || !prompt) return;
    if (!direct) {
      await runJob({
        section: "studio",
        job: "create",
        title: `Make ${kind}`,
        task: describe(prompt),
        media: kind,
      });
      return;
    }
    const out = await rpc(
      "gen.run",
      {
        project,
        kind: genKind,
        prompt,
        out: outName(prompt),
        ...(length ? { seconds: length } : {}),
        ...(counts && count > 1 ? { count } : {}),
        options: kind === "sound" ? {} : { ratio: shape },
      },
      LONG_MS,
    );
    toast.success(`Made ${out.files.length === 1 ? "1 file" : `${out.files.length} files`}`);
  };

  return (
    <Card className="grid gap-3 p-3">
      <AskBox
        rows={2}
        className="border-0 shadow-none"
        placeholder="Describe what to make: a frosty forest at dawn, a coin pickup sound…"
        onSend={make}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Segmented size="sm" label="Kind" value={kind} onChange={setKind} options={KINDS} />
        {kind === "sound" ? (
          <Select
            size="sm"
            label="Sound type"
            value={sound}
            onChange={setSound}
            options={SOUNDS}
            className="w-24"
          />
        ) : (
          <Select
            size="sm"
            label="Shape"
            value={shape}
            onChange={setShape}
            options={SHAPES}
            className="w-24"
          />
        )}
        {length ? (
          <Select
            size="sm"
            label="Length"
            value={String(length)}
            onChange={(v) => setSeconds({ ...seconds, [genKind]: Number(v) })}
            options={opts(lengths, "s")}
            className="w-20"
          />
        ) : null}
        {counts ? (
          <Select
            size="sm"
            label="How many"
            value={String(count)}
            onChange={(v) => setCount(Number(v))}
            options={[1, 2, 3, 4].map((n) => ({ value: String(n), label: `× ${n}` }))}
            className="w-16"
          />
        ) : null}
        <span className="ml-auto min-w-0 truncate text-xs text-faint">{note}</span>
      </div>
    </Card>
  );
}
