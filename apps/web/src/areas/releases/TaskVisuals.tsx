import { useEffect, useMemo, useRef, useState } from "react";
import { useProjectId, useThumbs } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { Release } from "@/generated/Release";
import type { Task } from "@/generated/Task";
import { Sketch } from "@/kit";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { mockupDoc } from "./plan";
import { taskVisuals, type Visual } from "./visuals";

export function useTaskVisuals(task: Task, release: Release | undefined) {
  const thumbs = useThumbs();
  return useMemo(
    () =>
      taskVisuals(
        task,
        release?.plan,
        thumbs ? { shots: thumbs.shots, dir: thumbs.dir } : undefined,
      ),
    [task, release?.plan, thumbs],
  );
}

/** A small picture beside a checklist item. */
export function VisualThumb({ visual, size = "sm" }: { visual: Visual; size?: "sm" | "md" }) {
  return (
    <span
      title={`${visual.from === "board" ? "Plan board" : "In the game"} · ${visual.title}`}
      className={cn(
        "shrink-0 self-start overflow-hidden rounded-[var(--radius-small)] border border-line bg-bg-2",
        size === "md" ? "h-24 w-14" : "h-12 w-8",
      )}
    >
      <VisualView visual={visual} />
    </span>
  );
}

/** A picture fitted in its box: a file as an image, a drawing inline, an HTML mockup in a closed frame. */
export function VisualView({
  visual,
  onSize,
}: {
  visual: Visual;
  /** A picture file's own size, once loaded. */
  onSize?: (w: number, h: number) => void;
}) {
  const projectId = useProjectId();
  if (!projectId) return null;
  const lower = visual.path.toLowerCase();
  if (lower.endsWith(".html")) {
    return <HtmlMockup path={visual.path} size={visual.item?.size ?? [390, 844]} />;
  }
  if (visual.item?.type === "sketch") return <SketchView path={visual.path} />;
  return (
    <img
      src={fileUrl(projectId, visual.path)}
      alt={visual.title}
      draggable={false}
      onLoad={(e) => onSize?.(e.currentTarget.naturalWidth, e.currentTarget.naturalHeight)}
      className="size-full object-contain"
    />
  );
}

function SketchView({ path }: { path: string }) {
  const projectId = useProjectId();
  const file = useRpc("file.read", projectId ? { project: projectId, path } : null);
  return <Sketch svg={file.data?.text} className="size-full text-fg" />;
}

/** An HTML mockup scaled to fit: sandboxed, no network, no input. */
function HtmlMockup({ path, size }: { path: string; size: [number, number] }) {
  const projectId = useProjectId();
  const file = useRpc("file.read", projectId ? { project: projectId, path } : null);
  const box = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      setFit(Math.min(el.clientWidth / size[0], el.clientHeight / size[1])),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, [size]);
  return (
    <div ref={box} className="relative size-full overflow-hidden">
      {file.data && fit > 0 ? (
        <iframe
          title="Mockup"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={mockupDoc(file.data.text)}
          className="pointer-events-none absolute top-1/2 left-1/2 border-0"
          style={{
            width: size[0],
            height: size[1],
            transform: `translate(-50%, -50%) scale(${fit})`,
          }}
        />
      ) : null}
    </div>
  );
}
