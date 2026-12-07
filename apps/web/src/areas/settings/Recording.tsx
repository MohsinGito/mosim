import { useProjectId } from "@/data/project";
import { useRpc, useRpcMutation } from "@/data/queries";
import type { RecordSettings } from "@/generated/RecordSettings";
import { Card, EmptyState, Segmented, Switch } from "@/kit";
import { Group, SettingRow } from "./common";

/*
 * Recording (Studio, plan `studio-video`): how Play records the game and takes pictures. The game
 * encodes with the computer's video chip and Mosim saves as it records, so a clip is ready at Stop.
 */

/** The project's recording settings (undefined until loaded). */
export function useRecordSettings(): RecordSettings | undefined {
  const projectId = useProjectId();
  return useRpc("studio.recordSettings", projectId ? { project: projectId } : null, {
    staleTime: 60_000,
  }).data;
}

/** Megabytes a minute at 1080p60 for each quality (the bitrates the game records with). */
const MB_PER_MIN = { light: 45, good: 90, best: 150, editing: 450 } as const;

function mbPerMin(quality: string): number {
  return MB_PER_MIN[quality as keyof typeof MB_PER_MIN] ?? MB_PER_MIN.good;
}

/** Settings › Recording: the picture, sound and timing of what Play records. */
export function Recording() {
  const projectId = useProjectId();
  const settings = useRecordSettings();
  const save = useRpcMutation("studio.setRecordSettings", {
    invalidate: ["studio.recordSettings"],
  });
  if (!projectId) {
    return (
      <EmptyState art="film" title="No game open">
        Open a game to set how it records.
      </EmptyState>
    );
  }
  if (!settings) return null;
  const set = (patch: Partial<RecordSettings>) =>
    save.mutate({ project: projectId, settings: { ...settings, ...patch } });
  const flag = (key: keyof RecordSettings, label: string) => (
    <Switch
      label={label}
      checked={Boolean(settings[key])}
      onChange={(v) => set({ [key]: v } as Partial<RecordSettings>)}
    />
  );
  const replayMb = Math.round((MB_PER_MIN.good * settings.replaySeconds) / 60);

  return (
    <div className="grid gap-8">
      <Group title="Picture">
        <Card className="grid divide-y divide-line">
          <SettingRow title="Size">
            <Segmented
              size="sm"
              label="Size"
              value={settings.size}
              onChange={(size) => set({ size })}
              options={[
                { value: "game", label: "Game size" },
                { value: "720p", label: "720p" },
                { value: "1080p", label: "1080p" },
                { value: "1440p", label: "1440p" },
                { value: "4k", label: "4K" },
              ]}
            />
          </SettingRow>
          <SettingRow title="Frames per second" hint="120 makes smooth slow motion later.">
            <Segmented
              size="sm"
              label="Frames per second"
              value={String(settings.fps)}
              onChange={(fps) => set({ fps: Number(fps) })}
              options={["30", "60", "120"].map((v) => ({ value: v, label: v }))}
            />
          </SettingRow>
          <SettingRow
            title="Quality"
            hint={`About ${mbPerMin(settings.quality)} MB a minute at 1080p60.`}
          >
            <Segmented
              size="sm"
              label="Quality"
              value={settings.quality}
              onChange={(quality) => set({ quality })}
              options={[
                { value: "light", label: "Light" },
                { value: "good", label: "Good" },
                { value: "best", label: "Best" },
                { value: "editing", label: "For editing" },
              ]}
            />
          </SettingRow>
          <SettingRow
            title="Shape"
            hint="The shape new videos start in. Recordings keep the game's shape."
          >
            <Segmented
              size="sm"
              label="Shape"
              value={settings.shape}
              onChange={(shape) => set({ shape })}
              options={[
                { value: "16:9", label: "16:9" },
                { value: "9:16", label: "9:16" },
                { value: "1:1", label: "1:1" },
                { value: "both", label: "Both" },
              ]}
            />
          </SettingRow>
        </Card>
      </Group>
      <Group title="Clean picture">
        <Card className="grid divide-y divide-line">
          <SettingRow title="Hide game buttons and score" hint="Hides the game's Mosim screens.">
            {flag("hideGameUi", "Hide game buttons and score")}
          </SettingRow>
          <SettingRow title="Hide debug drawing">
            {flag("hideDebug", "Hide debug drawing")}
          </SettingRow>
          <SettingRow title="Show taps and clicks" hint="Handy for tutorial videos.">
            {flag("showTaps", "Show taps and clicks")}
          </SettingRow>
        </Card>
      </Group>
      <Group title="Perfect frames">
        <Card className="grid divide-y divide-line">
          <SettingRow
            title="Never drop a frame"
            hint="The game runs slower while recording if it must, so every frame is captured. The video still plays at normal speed."
          >
            {flag("neverDrop", "Never drop a frame")}
          </SettingRow>
        </Card>
      </Group>
      <Group title="Sound">
        <Card className="grid divide-y divide-line">
          <SettingRow title="Game sound">{flag("gameSound", "Game sound")}</SettingRow>
        </Card>
      </Group>
      <Group title="Timing">
        <Card className="grid divide-y divide-line">
          <SettingRow title="Countdown">
            <Segmented
              size="sm"
              label="Countdown"
              value={String(settings.countdown)}
              onChange={(v) => set({ countdown: Number(v) })}
              options={[
                { value: "0", label: "Off" },
                { value: "3", label: "3 s" },
                { value: "5", label: "5 s" },
              ]}
            />
          </SettingRow>
          <SettingRow
            title="Always keep the last"
            hint={
              settings.replaySeconds
                ? `Did something great? Save it after it happened. Uses about ${replayMb} MB of memory while Play is open.`
                : "Did something great? Save it after it happened."
            }
          >
            <Segmented
              size="sm"
              label="Always keep the last"
              value={String(settings.replaySeconds)}
              onChange={(v) => set({ replaySeconds: Number(v) })}
              options={[
                { value: "0", label: "Off" },
                { value: "30", label: "30 s" },
                { value: "120", label: "2 min" },
              ]}
            />
          </SettingRow>
          <SettingRow title="New clip on each new scene">
            {flag("clipPerScene", "New clip on each new scene")}
          </SettingRow>
          <SettingRow
            title="Mark big moments for me"
            hint="Levels and steps, from the game's own events."
          >
            {flag("autoMarks", "Mark big moments for me")}
          </SettingRow>
        </Card>
      </Group>
    </div>
  );
}
