import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { Button } from "@/kit";
import { Mic } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { importFile } from "../Library";
import { freshIds, newClip, voiceOps } from "./actions";
import { useEditor } from "./context";

/*
 * Voiceover recording (plan `studio-video`, Phase 6 item 8): press Record voice and the edit plays
 * from the playhead while the microphone records; press Stop and the take lands on a sound track
 * where it was spoken (a track with room, else a new one, so takes over each other stack up).
 * The take is an MP4 sound (AAC or Opus) saved in Studio, so it plays and exports like any other.
 */

/** MP4 sound the editor can read back (its sample index is MP4 only). */
const TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4;codecs=opus", "audio/mp4"];

/** The recording format this computer has, or `null`. */
export function voiceType(): string | null {
  if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) return null;
  return TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

interface Take {
  rec: MediaRecorder;
  stream: MediaStream;
  ctx: AudioContext;
  analyser: AnalyserNode;
  chunks: Blob[];
  /** Timeline time the first sound was recorded at (µs). */
  at: number;
  began: number;
}

export function VoiceButton() {
  const ed = useEditor();
  const take = useRef<Take | null>(null);
  const [state, setState] = useState<"idle" | "starting" | "recording" | "saving">("idle");
  const [secs, setSecs] = useState(0);
  const meter = useRef<HTMLSpanElement>(null);
  const edRef = useRef(ed);
  edRef.current = ed;

  // The level and the time while recording.
  useEffect(() => {
    if (state !== "recording") return;
    let raf = 0;
    const buf = new Float32Array(1024);
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const t = take.current;
      if (!t) return;
      t.analyser.getFloatTimeDomainData(buf);
      let peak = 0;
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
      const db = 20 * Math.log10(Math.max(peak, 1e-5));
      if (meter.current)
        meter.current.style.width = `${Math.max(0, Math.min(1, 1 + db / 60)) * 100}%`;
      setSecs(Math.floor((performance.now() - t.began) / 1000));
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state]);

  // Closing the editor mid-take stops the microphone.
  useEffect(
    () => () => {
      const t = take.current;
      if (!t) return;
      t.rec.ondataavailable = null;
      t.rec.onstop = null;
      if (t.rec.state !== "inactive") t.rec.stop();
      for (const tr of t.stream.getTracks()) tr.stop();
      void t.ctx.close();
    },
    [],
  );

  const start = async () => {
    const type = voiceType();
    if (!type) {
      toast.error("This computer can't record sound Mosim can play back.");
      return;
    }
    setState("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        // Echo cancellation keeps the edit's own sound out of the take; the rest is left to
        // the clip's clean-up, where it can be changed later.
        audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
      });
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
      const rec = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 192_000 });
      const t: Take = { rec, stream, ctx, analyser, chunks: [], at: 0, began: 0 };
      rec.ondataavailable = (e) => {
        if (e.data.size) t.chunks.push(e.data);
      };
      rec.onstart = () => {
        // The take starts where the playhead is when the microphone does.
        t.at = Math.round(edRef.current.engine?.time ?? 0);
        t.began = performance.now();
        setState("recording");
      };
      rec.onstop = () => void save(t, type);
      take.current = t;
      await edRef.current.engine?.play();
      rec.start(250);
    } catch (e) {
      setState("idle");
      toast.error(`Can't record: ${(e as Error).message}`);
    }
  };

  const save = async (t: Take, type: string) => {
    take.current = null;
    for (const tr of t.stream.getTracks()) tr.stop();
    void t.ctx.close();
    const blob = new Blob(t.chunks, { type });
    if (!blob.size) {
      setState("idle");
      return;
    }
    setState("saving");
    try {
      const e = edRef.current;
      const path = await importFile(e.project, blob, `voiceover-${stamp()}.m4a`);
      const src = await rpc("studio.editSource", { project: e.project, path });
      const doc = edRef.current.doc;
      const [id] = freshIds(doc, 1, "vo");
      if (!id) return;
      const clip = newClip(id, src.source, src.length);
      edRef.current.apply(voiceOps(doc, clip, t.at));
      edRef.current.select(new Set([id]));
    } catch (err) {
      toast.error(`The take couldn't be saved: ${(err as Error).message}`);
    } finally {
      setState("idle");
    }
  };

  const stop = () => {
    edRef.current.engine?.pause();
    const t = take.current;
    if (t && t.rec.state !== "inactive") t.rec.stop();
  };

  if (state === "recording") {
    return (
      <Button
        size="sm"
        variant="ghost"
        onClick={stop}
        title="Stop and put the take on the timeline"
        className="text-bad"
      >
        <span aria-hidden className="size-2 animate-pulse rounded-full bg-bad" />
        Stop · {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
        <span aria-hidden className="relative h-1.5 w-10 overflow-hidden rounded-full bg-surface-3">
          <span ref={meter} className="absolute inset-y-0 left-0 w-0 bg-ok" />
        </span>
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={Mic}
      disabled={state !== "idle"}
      className={cn(state !== "idle" && "opacity-60")}
      title="Record your voice from the playhead while the video plays"
      onClick={() => void start()}
    >
      {state === "saving" ? "Saving…" : state === "starting" ? "Starting…" : "Record voice"}
    </Button>
  );
}

/** `20261125-1530`-style, so takes sort by when they were made. */
function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
