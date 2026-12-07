import { useEffect, useState } from "react";
import { useRpc } from "@/data/queries";
import { runJob } from "@/dock/ask";
import { Button, Dialog, Field, NumberField, Segmented, Switch, Textarea } from "@/kit";
import { Sparkles } from "@/kit/icons";

type Kind = "sfx" | "music";

/** The task a generation job gets, from the form. `direct` names the service Mosim calls
 * (Settings · Agent); without it the agent makes the files with its own tools. */
export function generateTask(input: {
  kind: Kind;
  prompt: string;
  event: string | null;
  variations: number;
  seconds: number;
  loop: boolean;
  audioDir: string;
  direct?: string | null;
}): string {
  const where = input.event
    ? `Add the files to the clips of \`${input.event}\` in audio/events.json`
    : "Create the event in audio/events.json and add the files to its clips";
  if (!input.direct) {
    const music = input.kind === "music";
    return [
      music
        ? `Make a music track: ${input.prompt.trim()}`
        : `Make ${input.variations} sound effect variation${input.variations === 1 ? "" : "s"}: ${input.prompt.trim()}`,
      music
        ? `Length about ${input.seconds} s${input.loop ? ", seamless loop (match the start and end, note loop points)" : ""}.`
        : "Keep them short and trimmed, loudness close to the game's other events.",
      `Make them with your own tools and save them under ${music ? `${input.audioDir}/music/` : `${input.audioDir}/`}.`,
      `${where}${music ? ` on the music bus${input.loop ? " with loop: true" : ""}` : ""}.`,
    ].join("\n");
  }
  if (input.kind === "music") {
    return [
      `Generate a music track with ${input.direct}: ${input.prompt.trim()}`,
      `Length about ${input.seconds} s${input.loop ? ", seamless loop (match the start and end, note loop points)" : ""}.`,
      `Make it with \`mosim gen music "<prompt>" --seconds ${input.seconds} --out ${input.audioDir}/music/<name>\` (Mosim holds the key and counts the cost).`,
      `${where} on the music bus${input.loop ? " with loop: true" : ""}.`,
    ].join("\n");
  }
  return [
    `Generate ${input.variations} sound effect variation${input.variations === 1 ? "" : "s"} with ${input.direct}: ${input.prompt.trim()}`,
    `Make them with \`mosim gen sfx "<prompt>" --count ${input.variations} --seconds <length> --out ${input.audioDir}/<snake_case_name>\` (Mosim holds the key and counts the cost).`,
    "Keep them short and trimmed, loudness close to the game's other events.",
    `${where}.`,
  ].join("\n");
}

/** Generate clips for an event: a short form that becomes the audio section's create job. */
export function GenerateDialog({
  open,
  onClose,
  event,
  audioDir,
}: {
  open: boolean;
  onClose: () => void;
  event: string | null;
  audioDir: string;
}) {
  const [kind, setKind] = useState<Kind>("sfx");
  const [prompt, setPrompt] = useState("");
  const [variations, setVariations] = useState(3);
  const [seconds, setSeconds] = useState(60);
  const [loop, setLoop] = useState(true);
  const settings = useRpc("settings.get", {});
  const providers = useRpc("gen.providers", {});
  const pick = settings.data?.media.sound;
  const direct =
    pick?.way === "direct"
      ? (providers.data?.find((p) => p.id === pick.provider)?.label ?? "ElevenLabs")
      : null;

  useEffect(() => {
    if (open) setKind(event?.startsWith("music.") ? "music" : "sfx");
  }, [open, event]);

  const start = () => {
    void runJob({
      section: "audio",
      job: "create",
      title: kind === "music" ? "Generate music" : "Generate sounds",
      task: generateTask({ kind, prompt, event, variations, seconds, loop, audioDir, direct }),
      targets: event ? [`sound:${event}`] : [],
      media: "sound",
    });
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={
        <span className="flex items-center gap-2">
          <Sparkles className="size-4 text-iris" />
          Generate {event ? <code className="font-mono">{event}</code> : "audio"}
        </span>
      }
      description={
        direct
          ? `An agent generates the files with ${direct}, saves them to the audio folder and puts them on the event.`
          : "An agent makes the files with its own tools, saves them to the audio folder and puts them on the event."
      }
      className="w-[min(520px,92vw)]"
      footer={
        <Button variant="iris" icon={Sparkles} disabled={!prompt.trim()} onClick={start}>
          Compile the job
        </Button>
      }
    >
      <div className="grid gap-4 p-4">
        <Segmented
          label="Kind"
          value={kind}
          onChange={setKind}
          options={[
            { value: "sfx", label: "Sound effect" },
            { value: "music", label: "Music" },
          ]}
        />
        <Field label={kind === "music" ? "Brief" : "What it sounds like"}>
          <Textarea
            autoFocus
            rows={3}
            value={prompt}
            placeholder={
              kind === "music"
                ? "calm frosty forest, music box and soft strings, 90 bpm"
                : "a soft wooden tap for buttons"
            }
            onChange={(e) => setPrompt(e.target.value)}
          />
        </Field>
        {kind === "sfx" ? (
          <NumberField
            label="variations"
            value={variations}
            min={1}
            max={8}
            onCommit={setVariations}
            className="w-40"
          />
        ) : (
          <div className="flex items-center gap-4">
            <NumberField
              label="seconds"
              value={seconds}
              min={5}
              max={300}
              step={5}
              onCommit={setSeconds}
              className="w-40"
            />
            <Switch label="Loop" checked={loop} onChange={setLoop} />
          </div>
        )}
        <p className="text-xs text-faint">
          {direct
            ? `Generation runs as an agent session; Mosim makes the ${direct} calls with your key and adds their cost to the session.`
            : "Generation runs as an agent session with the agent picked for sound."}{" "}
          Change this in Settings · Agent. You see the brief before it starts.
        </p>
      </div>
    </Dialog>
  );
}
