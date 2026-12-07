import type { ArtRequest } from "@/generated/ArtRequest";
import type { ChecklistItem } from "@/generated/ChecklistItem";
import type { SessionRecord } from "@/generated/SessionRecord";

/** One picture a task's art made, with the checklist item it settles. */
export type TaskPicture = {
  /** Project-relative image. */
  image: string;
  /** The file's name (`hud.png`). */
  name: string;
  request: ArtRequest;
  /** 1-based checklist item that names it, if any. */
  n: number | null;
  item: ChecklistItem | null;
  /** Every picture the item names is drawn, so approving it settles the item. */
  complete: boolean;
};

const ART_REF = /art:([A-Za-z0-9_\-./]+)/g;
const FILE = /[A-Za-z0-9_-]+\.(?:png|jpe?g|webp|gif)/g;

/** The art requests an item names (`art:mockups/v0-2`), in its text, done-when, made and evidence. */
export function artIds(item: ChecklistItem): string[] {
  const text = [item.text, item.doneWhen, item.evidence, ...(item.made ?? [])].join(" ");
  return [...text.matchAll(ART_REF)].map((m) =>
    ((m[1] ?? "").split("@")[0] ?? "").replace(/[.]+$/, ""),
  );
}

/** The picture files an item names (`hud.png`). */
function fileNames(item: ChecklistItem): string[] {
  return [...`${item.text} ${item.doneWhen ?? ""}`.matchAll(FILE)].map((m) => m[0]);
}

/** Each file's newest picture across a request's versions (a redraw of some keeps the rest). */
function newest(request: ArtRequest): string[] {
  const byName = new Map<string, string>();
  for (const v of request.versions) {
    for (const image of v.images) {
      const name = image.split("/").pop() ?? image;
      if (!byName.has(name)) byName.set(name, image);
    }
  }
  return [...byName.values()];
}

/**
 * The newest pictures of every art request the task's checklist names, each matched to the item
 * that names its file (else the first item naming its request). In checklist order, once each.
 */
export function taskPictures(checklist: ChecklistItem[], arts: ArtRequest[]): TaskPicture[] {
  const out: TaskPicture[] = [];
  const seen = new Set<string>();
  checklist.forEach((item) => {
    for (const id of artIds(item)) {
      const request = arts.find((a) => a.id === id);
      if (!request) continue;
      const images = newest(request);
      const drawn = new Set(images.map((i) => i.split("/").pop()));
      for (const image of images) {
        if (seen.has(image)) continue;
        seen.add(image);
        const name = image.split("/").pop() ?? image;
        const named = checklist.findIndex(
          (it) => artIds(it).includes(id) && fileNames(it).includes(name),
        );
        const i = named >= 0 ? named : checklist.findIndex((it) => artIds(it).includes(id));
        const owner = i >= 0 ? (checklist[i] ?? null) : null;
        out.push({
          image,
          name,
          request,
          n: owner ? i + 1 : null,
          item: owner,
          complete: owner ? fileNames(owner).every((f) => drawn.has(f)) : false,
        });
      }
    }
  });
  return out;
}

type SessionLink = Pick<SessionRecord, "id" | "task" | "forTask" | "spawnedBy" | "item" | "status">;

/**
 * Whether an art agent draws for the task now: one made for it, one its sessions started (the
 * art agent drawing while the task's session waits for it), or one drawing an art request its checklist
 * names. The task's own (code) session doesn't count.
 */
export function agentOnTask(
  taskId: string,
  checklist: ChecklistItem[],
  sessions: SessionLink[],
): boolean {
  const own = new Set(sessions.filter((s) => s.task === taskId).map((s) => s.id));
  const arts = new Set(checklist.flatMap(artIds));
  return sessions.some(
    (s) =>
      (s.status === "running" || s.status === "checking") &&
      (s.forTask === taskId ||
        (s.spawnedBy !== null && own.has(s.spawnedBy)) ||
        (s.item !== null && arts.has(s.item))),
  );
}
