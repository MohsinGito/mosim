import { useEffect, useMemo, useState } from "react";
import { useProjectId } from "@/data/project";
import type { RetentionState } from "@/generated/RetentionState";
import type { StripInfo } from "@/generated/StripInfo";
import { Badge, Button, confirmDelete, EmptyState, Select } from "@/kit";
import { Play } from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { useApp } from "@/stores/app";
import { clearPlays } from "./data";

/** One strip as a reel tile: its last frame with a play button; tap to play it in place, tap again to pause. */
function StripCard({ strip, place }: { strip: StripInfo; place: (at?: string) => string }) {
  const projectId = useProjectId() ?? "";
  const last = Math.max(0, strip.frames.length - 1);
  const [i, setI] = useState(last);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      setI((n) => {
        if (n + 1 >= strip.frames.length) {
          setPlaying(false);
          return n;
        }
        return n + 1;
      });
    }, 250);
    return () => clearInterval(id);
  }, [playing, strip.frames.length]);
  const frame = strip.frames[i];
  const near = frame
    ? strip.inputs.filter((x) => Math.abs(x.t - frame.t) < 500 && x.x !== undefined)
    : [];
  const secs = (t: number) => `${Math.round((t - strip.t) / 1000)} s`;
  return (
    <div className="grid content-start gap-1.5">
      {frame ? (
        <button
          type="button"
          aria-label={playing ? "Pause" : "Play"}
          onClick={() => {
            if (!playing && i >= last) setI(0);
            setPlaying(!playing);
          }}
          className="group relative overflow-hidden rounded-[var(--radius-card)] border border-line bg-bg-2 hover:border-line-2"
        >
          <img
            src={fileUrl(projectId, frame.file)}
            alt={`Frame ${secs(frame.t)} before the session ended`}
            className="block w-full"
          />
          {near.map((x) => (
            <span
              key={`${x.t}-${x.kind}`}
              className="absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-accent"
              style={{ left: `${(x.x ?? 0) * 100}%`, top: `${(x.y ?? 0) * 100}%` }}
            />
          ))}
          {playing ? null : (
            <span className="absolute inset-0 grid place-items-center">
              <span className="grid h-12 w-12 place-items-center rounded-full bg-chrome/80 text-fg backdrop-blur-sm transition-transform group-hover:scale-110">
                <Play size={22} />
              </span>
            </span>
          )}
          <span className="absolute top-1.5 right-1.5 rounded-full bg-chrome/80 px-1.5 text-2xs font-semibold text-fg tabular-nums backdrop-blur-sm">
            {secs(frame.t)}
          </span>
          <span className="absolute inset-x-0 bottom-0 h-0.5 bg-chrome/60">
            <span
              className="block h-full bg-accent"
              style={{ width: `${last > 0 ? (i / last) * 100 : 100}%` }}
            />
          </span>
        </button>
      ) : (
        <div className="grid aspect-[9/16] place-items-center rounded-[var(--radius-card)] border border-line bg-bg-2 p-3 text-center text-xs text-faint">
          No frames (the canvas couldn't be read).
        </div>
      )}
      <div className="grid gap-0.5 px-0.5">
        <span className="truncate text-sm text-fg">{place(strip.at)}</span>
        <span className="flex items-center gap-1.5 text-xs text-muted">
          <Badge tone={strip.origin === "real" ? "accent" : "neutral"}>
            {strip.origin === "real" ? "real player" : "your play"}
          </Badge>
          {Math.round(strip.playMs / 60_000)} min played
        </span>
      </div>
    </div>
  );
}

/**
 * Replays (doc 22, strips): the last 30 s before a session ended without the player moving on, recorded by
 * the runtime in dev and playtest builds. Filtered by where they end; the evidence, not a verdict.
 */
export function StripsView({ state }: { state: RetentionState }) {
  const projectId = useProjectId() ?? "";
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  const raw = route.params.at ?? "";
  const at = raw === "none" ? "" : raw;
  const filtered = raw !== "";
  const words = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of state.files.steps as { id?: string; says?: string }[])
      if (r.id) m.set(`step:${r.id}`, r.says ?? r.id);
    for (const r of state.files.levels as { id?: string; name?: string }[])
      if (r.id) m.set(`level:${r.id}`, r.name ?? r.id);
    return m;
  }, [state.files]);
  const place = (a?: string) => (a ? (words.get(a) ?? a) : "Before any mark");
  if (state.strips.length === 0) {
    return (
      <EmptyState
        art="film"
        title="No replays yet"
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button variant="primary" onClick={() => navigate("build")}>
              Make a playtest build
            </Button>
            <Button onClick={() => navigate("play")}>Play the game</Button>
          </div>
        }
      >
        When a player quits, Mosim keeps the last 30 seconds so you can watch what went wrong. Your
        own plays in Play record them, and so do playtest builds (turn on "Playtest build" in a web
        target's settings).
      </EmptyState>
    );
  }
  const places = [...new Set(state.strips.map((s) => s.at ?? ""))];
  const shown = filtered ? state.strips.filter((s) => (s.at ?? "") === at) : state.strips;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Select
          label="Where they quit"
          size="sm"
          value={raw || "all"}
          onChange={(v) => navigate("retention", ["strips"], v === "all" ? {} : { at: v })}
          options={[
            { value: "all", label: `Everywhere (${state.strips.length})` },
            ...places.map((p) => ({
              value: p || "none",
              label: `${place(p || undefined)} (${state.strips.filter((s) => (s.at ?? "") === p).length})`,
            })),
          ]}
        />
        <Button
          size="sm"
          variant="ghost"
          className="ml-auto"
          onClick={async () => {
            const yes = await confirmDelete({ title: "Clear replays?", action: "Clear" });
            if (yes) void clearPlays(projectId, "strips");
          }}
        >
          Clear replays
        </Button>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] items-start gap-3">
        {shown.slice(0, 30).map((s) => (
          <StripCard key={s.id} strip={s} place={place} />
        ))}
      </div>
      {shown.length > 30 ? (
        <p className="text-sm text-faint">
          {shown.length - 30} older replays here; pick a place to see fewer.
        </p>
      ) : null}
    </div>
  );
}
