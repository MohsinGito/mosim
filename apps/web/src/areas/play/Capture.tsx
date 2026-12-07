import type { MosimMessage } from "@mosim/runtime";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { RecordSettings } from "@/generated/RecordSettings";
import { IconButton, Tooltip } from "@/kit";
import { BookmarkPlus, Camera, Circle, History, Settings, Square } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { captureName, recorded, useCapture } from "@/stores/capture";
import type { GameSession } from "@/stores/game";
import { useRecordSettings } from "../settings/Recording";
import { sendLink, useSession } from "./link";

/*
 * Screenshots and clips of the running game for Studio (doc 08, plan `studio-video`). The Game
 * view's buttons ask the game (`capture`, `record`); the game encodes the clip with the computer's
 * video chip and streams it back, and Mosim saves it in Studio's "Play captures" as it records.
 */

/** The settings as the game reads them (the same fields; the game's types name each choice). */
function forGame(s: RecordSettings | undefined): { settings?: GameSettings } {
  return s ? { settings: s as GameSettings } : {};
}
type GameSettings = NonNullable<Extract<MosimMessage, { type: "record" }>["settings"]>;

/** "30 s", "2 min". */
function span(seconds: number): string {
  return seconds >= 60 ? `${seconds / 60} min` : `${seconds} s`;
}

/** `1:05`. */
function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Screenshot, Record (and Mark while recording), Save last…, for the game shown in `tab`. */
export function CaptureButtons({ session, tab }: { session: GameSession; tab: string }) {
  const projectId = useProjectId();
  const game = useSession(session);
  const rec = useCapture((s) => s.rec[session]);
  const settings = useRecordSettings();
  const navigate = useApp((s) => s.navigate);
  const [counting, setCounting] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!rec || rec.away) return;
    const t = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(t);
  }, [rec]);
  // The countdown before recording: one step a second, then Record.
  const startRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (counting <= 0) return;
    const t = setTimeout(() => {
      if (counting === 1) startRef.current();
      setCounting(counting - 1);
    }, 1000);
    return () => clearTimeout(t);
  }, [counting]);
  if (!projectId || !game?.connected) return null;
  // A clip of a Scenario is named after it.
  const where = game.status?.scenario ? game.status.scenario : tab;
  const shot = () =>
    void sendLink(projectId, session, { type: "capture", name: captureName(where) });
  startRef.current = () => {
    const name = captureName(where);
    useCapture.getState().start(session, name, tab);
    void sendLink(projectId, session, {
      type: "record",
      action: "start",
      name,
      ...forGame(settings),
    });
  };
  const record = () => {
    if (counting > 0) {
      setCounting(0);
      return;
    }
    if (rec) {
      void sendLink(projectId, session, { type: "record", action: "stop", name: rec.name });
      useCapture.getState().end(session);
      return;
    }
    if (settings?.countdown) setCounting(settings.countdown);
    else startRef.current();
  };
  const mark = () => {
    if (!rec) return;
    void sendLink(projectId, session, { type: "record", action: "mark", name: rec.name });
    toast("Moment marked", { duration: 1200 });
  };
  const replay = settings?.replaySeconds ?? 0;
  const saveReplay = () =>
    void rpc("studio.saveReplay", {
      project: projectId,
      session,
      name: captureName(`${where}-last`),
    }).catch((e: Error) => toast.error(`Not saved: ${e.message}`));
  return (
    <>
      <IconButton icon={Camera} label="Screenshot (saved to Studio)" onClick={shot} />
      {replay > 0 && !rec ? (
        <IconButton
          icon={History}
          label={`Save the last ${span(replay)} (saved to Studio)`}
          onClick={saveReplay}
        />
      ) : null}
      {rec ? (
        <>
          <IconButton icon={BookmarkPlus} label="Mark this moment" onClick={mark} />
          <Tooltip content="Stop recording (saved to Studio)" side="bottom">
            <button
              type="button"
              aria-label="Stop recording"
              onClick={record}
              className="inline-flex h-[var(--control-h)] items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-xs text-fg tabular-nums hover:bg-surface-3"
            >
              <span
                aria-hidden
                className={cn("size-2 rounded-full bg-bad", !rec.away && "animate-pulse")}
              />
              {clock(recorded(rec))}
              <Square aria-hidden className="size-3.5 text-muted" strokeWidth={1.75} />
            </button>
          </Tooltip>
        </>
      ) : counting > 0 ? (
        <Tooltip content="Cancel" side="bottom">
          <button
            type="button"
            aria-label="Cancel the countdown"
            onClick={record}
            className="inline-flex h-[var(--control-h)] min-w-[var(--control-h)] items-center justify-center rounded-[var(--radius-control)] px-2 text-xs text-fg tabular-nums hover:bg-surface-3"
          >
            {counting}
          </button>
        </Tooltip>
      ) : (
        <IconButton
          icon={Circle}
          label="Record a video (saved to Studio)"
          className="[&_svg]:fill-bad [&_svg]:text-bad"
          onClick={record}
        />
      )}
      <IconButton
        icon={Settings}
        label="Recording settings"
        onClick={() => navigate("settings", ["recording"])}
      />
    </>
  );
}

/**
 * Keeps each clip on the tab it started in: paused while that tab isn't showing its game,
 * resumed when it is again. `shown` is the session and tab on screen now, if any.
 */
export function useRecordingFollowsTab(shown: { session: GameSession; tab: string } | null) {
  const projectId = useProjectId();
  const recs = useCapture((s) => s.rec);
  useEffect(() => {
    if (!projectId) return;
    for (const [session, r] of Object.entries(recs) as [GameSession, (typeof recs)["game"]][]) {
      if (!r) continue;
      const here = shown?.session === session && shown.tab === r.tab;
      if (here === !r.away) continue;
      useCapture.getState().setAway(session, !here);
      void sendLink(projectId, session, {
        type: "record",
        action: here ? "resume" : "pause",
        name: r.name,
      });
    }
  }, [projectId, recs, shown?.session, shown?.tab]);
  // The view went away (another area opened): every clip waits for its tab.
  useEffect(
    () => () => {
      if (!projectId) return;
      for (const [session, r] of Object.entries(useCapture.getState().rec) as [
        GameSession,
        (typeof recs)["game"],
      ][]) {
        if (!r || r.away) continue;
        useCapture.getState().setAway(session, true);
        void sendLink(projectId, session, { type: "record", action: "pause", name: r.name });
      }
    },
    [projectId],
  );
}

/**
 * Says when a screenshot or clip from this game is saved (or why not), and ends a clip whose
 * game stopped. Mounted with the shared game, so it speaks whichever tab is open.
 */
export function useCaptureNotes(session: GameSession) {
  const game = useSession(session);
  const navigate = useApp((s) => s.navigate);
  const note = game?.capture;
  // Notes from before Mosim opened this view are old: say nothing about them.
  const seen = useRef(Date.now());
  useEffect(() => {
    if (!note || note.at <= seen.current) return;
    seen.current = note.at;
    const what = note.kind === "shot" ? "Screenshot" : "Video";
    if (note.error) toast.error(`${what} not saved: ${note.error}`);
    else
      toast.success(`${what} saved to Studio`, {
        action: {
          label: "Open",
          onClick: () =>
            note.path
              ? navigate("studio", [note.kind === "shot" ? "picture" : "video", note.path])
              : navigate("studio"),
        },
      });
  }, [note, navigate]);
  const connected = game?.connected ?? false;
  useEffect(() => {
    if (!connected) useCapture.getState().end(session);
  }, [connected, session]);
  // "Always keep the last…": the game keeps encoding while it's open, and Mosim keeps the
  // seconds. Said again whenever the game (re)connects or the setting changes.
  const projectId = useProjectId();
  const settings = useRecordSettings();
  const key = settings ? JSON.stringify(settings) : "";
  useEffect(() => {
    if (!projectId || !connected || !key) return;
    void sendLink(projectId, session, {
      type: "record",
      action: "replay",
      name: "replay",
      ...forGame(JSON.parse(key) as RecordSettings),
    });
  }, [projectId, connected, session, key]);
}
