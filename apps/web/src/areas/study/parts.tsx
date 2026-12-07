import type { ReactNode } from "react";
import { useProjectId } from "@/data/project";
import { Illustration } from "@/kit";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";

/** Where a fact came from: a screen, a video second, a table, a clip. */
export function Cite({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <span className="ml-1 inline-flex h-4 items-center rounded-[4px] bg-surface-3 px-1.5 align-[1px] text-[9.5px] font-semibold whitespace-nowrap text-muted">
      {children}
    </span>
  );
}

/** What was looked for and not found. */
export function NotMeasured({ children }: { children?: ReactNode }) {
  return <span className="text-faint italic">{children ?? "not measured"}</span>;
}

/** A game's picture, or a quiet stand-in. */
export function Cover({ path, className }: { path: string | undefined; className?: string }) {
  const project = useProjectId();
  if (!path || !project) {
    return (
      <span className={cn("grid place-items-center overflow-hidden bg-bg-2", className)}>
        <Illustration name="compass" className="size-2/3 opacity-60" />
      </span>
    );
  }
  return (
    <img
      src={fileUrl(project, path)}
      alt=""
      loading="lazy"
      className={cn("object-cover", className)}
    />
  );
}

/** A section title with a quiet note beside it. */
export function SectionTitle({ title, note }: { title: string; note?: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3">
      <h2 className="text-md font-semibold text-fg">{title}</h2>
      {note ? <span className="text-xs text-faint">{note}</span> : null}
    </div>
  );
}
