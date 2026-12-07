/**
 * Decoding, analysis and preview playback for the Audio tab. Each file is fetched and decoded
 * once per session (cached by URL); analysis (length, loudness, peaks) is cached with it.
 */
import { useEffect, useState } from "react";
import { fileUrl } from "@/lib/core";
import { integratedLoudness, peaks } from "./loudness";
import { type Bus, clipPath, mixVolume, type SoundEvent } from "./model";

export interface Analysis {
  buffer: AudioBuffer;
  duration: number;
  lufs: number;
  peaks: number[];
}

const PEAK_BINS = 96;
let context: AudioContext | null = null;
const cache = new Map<string, Promise<Analysis>>();
const done = new Map<string, Analysis>();

function audio(): AudioContext {
  context ??= new AudioContext();
  return context;
}

/** Decodes and analyzes a project file (project-relative path). Cached. */
export function analyze(project: string, path: string): Promise<Analysis> {
  const url = fileUrl(project, path);
  let job = cache.get(url);
  if (!job) {
    job = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${path}: ${res.status}`);
      const buffer = await audio().decodeAudioData(await res.arrayBuffer());
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) =>
        buffer.getChannelData(i),
      );
      const analysis: Analysis = {
        buffer,
        duration: buffer.duration,
        lufs: integratedLoudness(channels, buffer.sampleRate),
        peaks: peaks(channels, PEAK_BINS),
      };
      done.set(url, analysis);
      return analysis;
    })();
    cache.set(url, job);
    job.catch(() => cache.delete(url));
  }
  return job;
}

/** The analysis of one file, once ready (undefined while loading, `error` if it can't decode). */
export function useAnalysis(
  project: string | null,
  path: string | null,
): { analysis?: Analysis; error?: string } {
  const url = project && path ? fileUrl(project, path) : null;
  const [state, setState] = useState<{ analysis?: Analysis; error?: string }>(() => {
    const ready = url ? done.get(url) : undefined;
    return ready ? { analysis: ready } : {};
  });
  useEffect(() => {
    if (!project || !path || !url) return;
    const ready = done.get(url);
    if (ready) {
      setState({ analysis: ready });
      return;
    }
    let live = true;
    setState({});
    analyze(project, path).then(
      (analysis) => live && setState({ analysis }),
      (e: Error) => live && setState({ error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [project, path, url]);
  return state;
}

export interface Playing {
  stop: () => void;
  clip: string;
  pitch: number;
  done: Promise<void>;
}

let current: Playing | null = null;

/** Stops whatever preview is playing. */
export function stopPreview() {
  current?.stop();
  current = null;
}

/**
 * Plays an event the way the game does: a random clip, a random pitch in its range, at
 * event × bus × master volume, with its fade and loop.
 */
export async function playEvent(
  project: string,
  audioDir: string,
  event: SoundEvent,
  buses: Map<string, Bus>,
): Promise<Playing | null> {
  if (event.clips.length === 0) return null;
  stopPreview();
  const clip = event.clips[Math.floor(Math.random() * event.clips.length)] ?? "";
  const [lo, hi] = event.pitch ?? [1, 1];
  const pitch = lo + Math.random() * (hi - lo);
  const { buffer } = await analyze(project, clipPath(audioDir, clip));
  const ctx = audio();
  if (ctx.state === "suspended") await ctx.resume();
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = pitch;
  source.loop = Boolean(event.loop);
  const gain = ctx.createGain();
  const volume = mixVolume(event, buses);
  const fade = (event.fade ?? 0) / 1000;
  if (fade > 0) {
    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(volume, ctx.currentTime + fade);
  } else {
    gain.gain.value = volume;
  }
  source.connect(gain).connect(ctx.destination);
  source.start();
  const ended = new Promise<void>((resolve) => {
    source.onended = () => resolve();
  });
  const playing: Playing = {
    clip,
    pitch,
    done: ended,
    stop: () => {
      if (fade > 0) {
        gain.gain.cancelScheduledValues(ctx.currentTime);
        gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime);
        gain.gain.linearRampToValueAtTime(0, ctx.currentTime + fade);
        source.stop(ctx.currentTime + fade);
      } else {
        source.stop();
      }
    },
  };
  current = playing;
  void ended.then(() => {
    if (current === playing) current = null;
  });
  return playing;
}

/** Plays one file as-is (library preview). */
export async function playFile(project: string, path: string): Promise<Playing> {
  stopPreview();
  const { buffer } = await analyze(project, path);
  const ctx = audio();
  if (ctx.state === "suspended") await ctx.resume();
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  source.start();
  const ended = new Promise<void>((resolve) => {
    source.onended = () => resolve();
  });
  const playing: Playing = { clip: path, pitch: 1, done: ended, stop: () => source.stop() };
  current = playing;
  return playing;
}
