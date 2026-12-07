import { cn } from "@/lib/utils";

export type Tone = "ok" | "warn" | "bad" | "info" | "iris" | "accent" | "neutral";

/** One look per status word across the whole app (doc 13). */
const WORDS: Record<string, Tone> = {
  pass: "ok",
  passing: "ok",
  done: "ok",
  ok: "ok",
  decided: "ok",
  connected: "ok",
  warn: "warn",
  waiting: "warn",
  blocked: "warn",
  review: "warn",
  draft: "neutral",
  fail: "bad",
  failed: "bad",
  error: "bad",
  disconnected: "bad",
  running: "iris",
  building: "iris",
  checking: "iris",
  now: "accent",
  next: "info",
  idea: "neutral",
  later: "neutral",
  todo: "info",
  planned: "neutral",
  planning: "iris",
  shipping: "accent",
  shipped: "ok",
  skip: "neutral",
  stopped: "neutral",
  queued: "neutral",
  drawing: "iris",
  stale: "warn",
  connecting: "warn",
};

export const toneText: Record<Tone, string> = {
  ok: "text-ok",
  warn: "text-warn",
  bad: "text-bad",
  info: "text-info",
  iris: "text-iris",
  accent: "text-accent",
  neutral: "text-faint",
};

export const toneBg: Record<Tone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  bad: "bg-bad",
  info: "bg-info",
  iris: "bg-iris",
  accent: "bg-accent",
  neutral: "bg-faint",
};

export function toneOf(word: string): Tone {
  return WORDS[word.toLowerCase()] ?? "neutral";
}

export function Dot({ tone, live, className }: { tone: Tone; live?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-block size-1.5 shrink-0 rounded-full",
        toneBg[tone],
        live && "animate-breathe",
        className,
      )}
    />
  );
}

/** A dot and a word: `● passing`. */
export function Status({
  word,
  label,
  tone,
  live,
  className,
}: {
  word: string;
  label?: string;
  tone?: Tone;
  live?: boolean;
  className?: string;
}) {
  const t = tone ?? toneOf(word);
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs text-muted", className)}>
      <Dot tone={t} live={live ?? t === "iris"} />
      {label ?? word}
    </span>
  );
}
