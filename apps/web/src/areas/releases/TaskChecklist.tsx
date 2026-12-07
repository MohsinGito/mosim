import { useState } from "react";
import { toast } from "sonner";
import { taskTab } from "@/areas/shared/taskTabs";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { ChecklistItem } from "@/generated/ChecklistItem";
import type { Task } from "@/generated/Task";
import { Badge } from "@/kit";
import { Check, CircleCheck, Crosshair, Plus } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { VisualThumb } from "./TaskVisuals";
import type { Visual } from "./visuals";

/** The task's checklist, one card per item: what it is, when it's done, its picture. */
export function TaskChecklist({ card, pictures }: { card: Task; pictures: (Visual | null)[] }) {
  const projectId = useProjectId();
  const [adding, setAdding] = useState("");

  const tick = async (n: number, done: boolean) => {
    if (!projectId) return;
    try {
      await rpc("task.tick", {
        project: projectId,
        id: card.id,
        item: n,
        done,
        evidence: "",
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const add = async () => {
    const text = adding.trim();
    if (!text || !projectId) return;
    const [itemText = text, doneWhen] = text.split(/\s*·?\s*done when:\s*/);
    try {
      await rpc("task.checklist", {
        project: projectId,
        id: card.id,
        items: [
          ...card.checklist,
          { text: itemText, done: false, doneWhen: doneWhen ?? null, evidence: null },
        ],
      });
      setAdding("");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <section className="grid gap-3">
      <ol className="grid gap-2">
        {card.checklist.map((item, i) => (
          <ItemCard
            // biome-ignore lint/suspicious/noArrayIndexKey: items are numbered by position (tick N)
            key={`${i}-${item.text}`}
            card={card}
            item={item}
            n={i + 1}
            picture={pictures[i] ?? null}
            onTick={(done) => void tick(i + 1, done)}
          />
        ))}
      </ol>

      <div className="grid gap-1.5">
        <label className="flex items-center gap-2 rounded-[var(--radius-card)] border border-dashed border-line-2 px-3 focus-within:border-[color-mix(in_srgb,var(--accent)_60%,var(--line-2))] hover:bg-surface-2">
          <Plus className="size-4 shrink-0 text-faint" />
          <input
            aria-label="Add checklist item"
            value={adding}
            placeholder="Add item"
            onChange={(e) => setAdding(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void add();
              if (e.key === "Escape") setAdding("");
            }}
            className="h-9 min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-faint"
          />
        </label>
        {adding ? (
          <p className="px-1 text-2xs text-faint">
            Add <code className="font-mono">· done when: …</code> to say how to see it&apos;s done.
            Enter adds.
          </p>
        ) : null}
      </div>
    </section>
  );
}

function ItemCard({
  card,
  item,
  n,
  picture,
  onTick,
}: {
  card: Task;
  item: ChecklistItem;
  n: number;
  picture: Visual | null;
  onTick: (done: boolean) => void;
}) {
  const navigate = useApp((s) => s.navigate);
  const tab = taskTab(item.section);
  return (
    <li
      {...dragRef(
        `request:${card.id}/${n}`,
        item.text.length > 60 ? `${item.text.slice(0, 59)}…` : item.text,
      )}
      className={cn(
        "flex gap-3 rounded-[var(--radius-card)] border px-3 py-2.5",
        item.done
          ? "border-[color-mix(in_srgb,var(--ok)_30%,var(--line))] bg-[color-mix(in_srgb,var(--ok)_6%,transparent)]"
          : "border-line bg-surface hover:border-line-2",
      )}
    >
      <button
        type="button"
        aria-label={item.done ? "Untick" : "Tick"}
        title={item.done ? "Untick" : "Tick"}
        onClick={() => onTick(!item.done)}
        className="mt-px shrink-0 self-start"
      >
        {item.done ? (
          <CircleCheck className="size-5 text-ok" />
        ) : (
          <span className="grid size-5 place-items-center rounded-full border border-line-2 text-2xs text-faint tabular-nums hover:border-accent hover:text-fg">
            {n}
          </span>
        )}
      </button>
      <div className="grid min-w-0 flex-1 content-start gap-1.5">
        <p className={cn("text-sm leading-5", item.done ? "text-muted" : "text-fg")}>{item.text}</p>
        {item.doneWhen ? (
          <span className="flex w-fit max-w-full items-start gap-1.5 rounded-[var(--radius-small)] bg-surface-3 px-1.5 py-1 font-mono text-2xs leading-4 text-muted">
            <Crosshair className="mt-px size-3 shrink-0 text-faint" />
            <span className="min-w-0 break-words">{item.doneWhen}</span>
          </span>
        ) : null}
        {item.done && item.evidence ? (
          <span className="flex items-start gap-1.5 text-2xs leading-4 text-ok/80">
            <Check className="mt-px size-3 shrink-0" />
            <span className="min-w-0 break-words">{item.evidence}</span>
          </span>
        ) : null}
        {tab ? (
          <button
            type="button"
            onClick={() =>
              // Play keeps the view it was on; the request opens over it.
              navigate(tab.area, tab.area === "play" ? undefined : [], { ask: `${card.id}/${n}` })
            }
            title={`Made in the ${tab.label} tab: open the request there`}
            className="w-fit"
          >
            <Badge tone="iris">{tab.label}</Badge>
          </button>
        ) : null}
      </div>
      {picture ? <VisualThumb visual={picture} size="md" /> : null}
    </li>
  );
}
