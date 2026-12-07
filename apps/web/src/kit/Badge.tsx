import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Tone } from "./Status";

const tones: Record<Tone, string> = {
  ok: "text-ok bg-[color-mix(in_srgb,var(--ok)_12%,transparent)]",
  warn: "text-warn bg-[color-mix(in_srgb,var(--warn)_13%,transparent)]",
  bad: "text-bad bg-[color-mix(in_srgb,var(--bad)_13%,transparent)]",
  info: "text-info bg-[color-mix(in_srgb,var(--info)_13%,transparent)]",
  iris: "text-iris-2 bg-[color-mix(in_srgb,var(--iris)_16%,transparent)]",
  accent: "text-accent-2 bg-[color-mix(in_srgb,var(--accent)_14%,transparent)]",
  neutral: "text-muted bg-surface-3",
};

export function Badge({
  children,
  tone = "neutral",
  mono,
  className,
  title,
}: {
  children: ReactNode;
  tone?: Tone;
  mono?: boolean;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-[18px] shrink-0 items-center gap-1 rounded-[var(--radius-small)] px-1.5 text-2xs font-medium",
        mono && "font-mono",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
