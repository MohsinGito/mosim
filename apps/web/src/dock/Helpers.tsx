import { memo, useState } from "react";
import { toast } from "sonner";
import { duration } from "@/areas/shared/Session";
import { rpc } from "@/data/core";
import { useRpc } from "@/data/queries";
import type { SessionRecord } from "@/generated/SessionRecord";
import { Button, Dot, Popover, Spinner, type Tone } from "@/kit";
import { ArrowLeft, ImageIcon, StopIcon } from "@/kit/icons";
import { previewUrl } from "@/lib/core";
import { cn, plural } from "@/lib/utils";
import { type HelperPicture, type HelperState, helperState } from "./spawned";

const TONE: Record<HelperState, Tone> = {
  drawing: "warn",
  waiting: "warn",
  done: "ok",
  failed: "bad",
  stopped: "neutral",
};

const WORD: Record<HelperState, string> = {
  drawing: "Drawing",
  waiting: "Waiting",
  done: "Done",
  failed: "Failed",
  stopped: "Stopped",
};

/** A helper's name without its role in front (`Art · Gem icon` → `Gem icon`; older ones say Codex). */
export const helperName = (r: SessionRecord) =>
  (r.title || r.item || r.id).replace(/^(Art|Codex) · /, "");

/** An agent's name from its id (`codex` → `Codex`). */
function useAgentName() {
  const agents = useRpc("harness.list", {}).data ?? [];
  return (id: string) => agents.find((h) => h.id === id)?.label ?? id;
}

/** A helper's first picture, or a spinner while it draws. */
function Thumb({
  project,
  record,
  picture,
  className,
}: {
  project: string;
  record: SessionRecord;
  picture: string | undefined;
  className?: string;
}) {
  const state = helperState(record);
  return (
    <span
      className={cn(
        "checker relative grid size-5 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-small)] border border-line-2",
        className,
      )}
    >
      {picture ? (
        <img
          src={previewUrl(project, picture)}
          alt=""
          loading="lazy"
          decoding="async"
          className="size-full object-contain"
          draggable={false}
        />
      ) : state === "drawing" ? (
        <Spinner className="size-3 text-warn" />
      ) : (
        <ImageIcon className="size-3 text-faint" />
      )}
    </span>
  );
}

/** Where a helper is and for how long: `● Drawing · 0:42`. */
function HelperStatus({ record }: { record: SessionRecord }) {
  const state = helperState(record);
  return (
    <span className="inline-flex items-center gap-1.5 text-xs whitespace-nowrap tabular-nums">
      <Dot tone={TONE[state]} live={state === "drawing"} />
      <span className={state === "stopped" ? "text-faint" : "text-muted"}>
        {WORD[state]} · {duration(record)}
      </span>
    </span>
  );
}

/**
 * The art helpers a session started, as a row of their pictures in the header; the popover lists
 * each one's state, time and cost, and opens its terminal.
 */
export function HelpersButton({
  project,
  helpers,
  pictures,
  onOpen,
}: {
  project: string;
  helpers: SessionRecord[];
  pictures: HelperPicture[];
  onOpen: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const agentName = useAgentName();
  const drawing = helpers.filter((h) => helperState(h) === "drawing").length;
  const first = (id: string) => pictures.find((p) => p.helper === id)?.path;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      className="w-80 p-0"
      trigger={
        <button
          type="button"
          aria-label="Art helpers this agent started"
          className={cn(
            "flex h-7 shrink-0 items-center gap-2 rounded-[var(--radius-control)] px-1.5 text-xs text-muted hover:bg-surface-2 hover:text-fg",
            open && "bg-surface-2 text-fg",
          )}
        >
          <span className="flex">
            {helpers.slice(0, 4).map((h, i) => (
              <Thumb
                key={h.id}
                project={project}
                record={h}
                picture={first(h.id)}
                className={cn("ring-2 ring-bg", i > 0 && "-ml-1.5")}
              />
            ))}
          </span>
          {drawing ? (
            <span className="text-warn">{drawing} drawing</span>
          ) : (
            plural(helpers.length, "helper")
          )}
        </button>
      }
    >
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-1.5">
        <span className="text-sm font-semibold text-fg">Art helpers</span>
        <span className="text-xs text-faint">started by this agent</span>
      </div>
      <div className="grid gap-px px-1 pb-1">
        {helpers.map((h) => (
          <button
            key={h.id}
            type="button"
            onClick={() => {
              setOpen(false);
              onOpen(h.id);
            }}
            className="grid grid-cols-[32px_1fr_auto] items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-surface-3"
          >
            <Thumb project={project} record={h} picture={first(h.id)} className="size-8" />
            <span className="min-w-0">
              <span className="block truncate text-sm text-fg">{helperName(h)}</span>
              <span className="block truncate font-mono text-2xs text-faint">
                {agentName(h.harness)}
                {h.item ? ` · ${h.item}` : ""}
              </span>
            </span>
            <span className="grid justify-items-end gap-0.5">
              <HelperStatus record={h} />
            </span>
          </button>
        ))}
      </div>
      <p className="border-t border-line px-3 py-2 text-xs text-faint">
        Pick one to watch it. It tells the main agent when it's done.
      </p>
    </Popover>
  );
}

/** What shows over a helper's terminal: its state, cost, Stop, and the way back. */
export function HelperBar({
  project,
  record,
  onBack,
}: {
  project: string;
  record: SessionRecord;
  onBack: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const agentName = useAgentName();
  const stop = async () => {
    setBusy(true);
    try {
      await rpc("session.stop", { project, id: record.id });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-9 shrink-0 items-center gap-2.5 border-b border-line px-3">
      <HelperStatus record={record} />
      <span className="text-xs text-faint">{agentName(record.harness)}</span>
      <span className="ml-auto flex items-center gap-1.5">
        {helperState(record) === "drawing" ? (
          <Button
            size="sm"
            variant="outline"
            icon={StopIcon}
            loading={busy}
            onClick={() => void stop()}
          >
            Stop
          </Button>
        ) : null}
        <Button size="sm" variant="outline" icon={ArrowLeft} onClick={onBack}>
          Main agent
        </Button>
      </span>
    </div>
  );
}

/** The pictures the session's helpers made, as a row; one click opens it in the image viewer. */
export const PictureRow = memo(function PictureRow({
  project,
  pictures,
  onOpen,
}: {
  project: string;
  pictures: HelperPicture[];
  onOpen: (picture: HelperPicture) => void;
}) {
  return (
    <div className="flex shrink-0 gap-1.5 overflow-x-auto border-b border-line p-2">
      {pictures.map((p) => (
        <button
          key={`${p.helper}:${p.path}`}
          type="button"
          title={p.path.split("/").pop()}
          onClick={() => onOpen(p)}
          className="checker grid size-11 shrink-0 cursor-zoom-in place-items-center overflow-hidden rounded-[var(--radius-control)] border border-line animate-fade-in hover:border-line-2"
        >
          <img
            src={previewUrl(project, p.path)}
            alt=""
            loading="lazy"
            decoding="async"
            className="size-full object-contain p-1"
            draggable={false}
          />
        </button>
      ))}
    </div>
  );
});
