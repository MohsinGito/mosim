import { useMemo, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useArt, useProjectId, useSessions } from "@/data/project";
import type { Task } from "@/generated/Task";
import { Badge, Button, Spinner } from "@/kit";
import { Check } from "@/kit/icons";
import { plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { artUrl, useArtStamps } from "../art/stamps";
import { agentOnTask, artIds, type TaskPicture, taskPictures } from "./pictures";

/**
 * The pictures the task's art made (a Pre-production task's mockups and masters), the task's
 * Made tab's end, with one button for them all once no agent is on it: "Approve" settles
 * them (comments drawn on a picture in the art panel go straight to the agent, doc 32). While an agent works, an empty card at the end shows it building.
 * Clicking a picture opens it in the art panel.
 */
export function TaskPictures({ task }: { task: Task }) {
  const projectId = useProjectId();
  const arts = useArt();
  useArtStamps();
  const pictures = useMemo(() => taskPictures(task.checklist, arts ?? []), [task, arts]);
  const [busy, setBusy] = useState(false);
  const sessions = useSessions();
  // An art agent drawing for it now (started by the task's session, or one made for it).
  const working = agentOnTask(task.id, task.checklist, sessions ?? []);
  const hasArt = task.checklist.some((i) => artIds(i).length > 0);
  if (!projectId) return null;
  if (pictures.length === 0 && !(working && hasArt))
    return <p className="text-sm text-faint">Nothing drawn for this task yet.</p>;

  // A Done task was accepted whole, so everything it made is approved.
  const done = task.status === "done";
  const isApproved = (p: TaskPicture) => done || Boolean(p.item?.approved);
  const waiting = pictures.filter((p) => !isApproved(p));
  // Items whose every picture is drawn are approved whole; the rest go to the agent as an OK.
  const settles = [...new Set(waiting.filter((p) => p.complete && p.n).map((p) => p.n ?? 0))];
  const blocked = task.blocked.length > 0;
  const canApprove = waiting.length > 0 && (settles.length > 0 || blocked);

  // Blocked: the answer that unblocks it; otherwise a comment, which resumes its session.
  const tell = (note: string) =>
    blocked
      ? rpc("task.unblock", { project: projectId, id: task.id, note })
      : rpc("task.comment", { project: projectId, id: task.id, text: note });

  const approve = async () => {
    setBusy(true);
    try {
      for (const n of settles) {
        await rpc("task.approve", { project: projectId, id: task.id, item: n });
      }
      if (blocked) {
        await tell(`Approved ${waiting.map((p) => p.name).join(", ")}. Go on in this style.`);
      }
      toast.success(`Approved ${plural(waiting.length, "picture")}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="grid min-w-0 gap-2">
      <div className="flex items-center gap-2">
        <h3 className="flex items-baseline gap-2 text-xs font-medium text-faint">
          Pictures
          <span className="tabular-nums">
            {waiting.length > 0 ? `${waiting.length} waiting` : "all approved"}
          </span>
        </h3>
        <span className="ml-auto">
          {working ? (
            <span className="flex items-center gap-1.5 text-2xs text-faint">
              <Spinner className="size-3" />
              Working
            </span>
          ) : canApprove ? (
            <Button size="sm" variant="primary" icon={Check} loading={busy} onClick={approve}>
              Approve
            </Button>
          ) : waiting.length > 0 ? (
            <span className="text-2xs text-faint">More coming</span>
          ) : null}
        </span>
      </div>
      <ul className="flex flex-wrap gap-3">
        {pictures.map((p) => (
          <Picture key={p.image} picture={p} approved={isApproved(p)} />
        ))}
        {working ? <Building aspect={pictures[0]?.request.size ?? [9, 16]} /> : null}
      </ul>
    </section>
  );
}

/** The next picture on its way: an empty card that shimmers while the agent works. */
function Building({ aspect: [w, h] }: { aspect: [number, number] }) {
  return (
    <li className="grid w-32 shrink-0 content-start gap-1.5" aria-busy>
      <div
        className="grid animate-pulse place-items-center rounded-[var(--radius-card)] border border-dashed border-line-2 bg-surface-2"
        style={{ aspectRatio: `${w} / ${h}` }}
      >
        <Spinner className="size-4 text-faint" />
      </div>
      <span className="text-xs text-faint">Drawing…</span>
    </li>
  );
}

function Picture({ picture: p, approved }: { picture: TaskPicture; approved: boolean }) {
  const projectId = useProjectId();
  const openArt = useApp((s) => s.openArt);
  const [w, h] = p.request.size ?? [1, 1];
  const label = p.name.replace(/\.[^.]+$/, "");
  return (
    <li className="grid w-32 shrink-0 content-start gap-1.5">
      <button
        type="button"
        onClick={() => openArt(p.request.id, p.image)}
        title="Open to look closer"
        className="checker overflow-hidden rounded-[var(--radius-card)] border border-line outline-none transition-[border-color] duration-[var(--dur-fast)] hover:border-line-2 focus-visible:ring-2 focus-visible:ring-accent"
        style={{ aspectRatio: `${w} / ${h}` }}
      >
        {projectId ? (
          <img
            src={artUrl(projectId, p.image)}
            alt={label}
            loading="lazy"
            draggable={false}
            className="size-full object-contain"
          />
        ) : null}
      </button>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate text-xs text-fg" title={p.name}>
          {label}
        </span>
        {approved ? (
          <Badge tone="ok">
            <Check className="size-3" />
          </Badge>
        ) : null}
      </span>
    </li>
  );
}
