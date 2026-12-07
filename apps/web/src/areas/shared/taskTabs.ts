import type { ChecklistItem } from "@/generated/ChecklistItem";
import type { Release } from "@/generated/Release";
import type { ReleasesState } from "@/generated/ReleasesState";
import type { Task } from "@/generated/Task";
import type { AreaId } from "@/stores/app";

/** The tab a checklist tag (`[art]`) belongs to, and the job its agent runs. */
export interface TaskTab {
  area: AreaId;
  label: string;
  /** Sessions of these sections work on its items. */
  sections: string[];
  section: string;
  job: string;
}

const TABS: Record<string, TaskTab> = {
  art: { area: "play", label: "Art", sections: ["art"], section: "art", job: "draw" },
  animation: {
    area: "characters",
    label: "Animation",
    sections: ["animation", "characters"],
    section: "animation",
    job: "set",
  },
  feel: { area: "play", label: "Feel", sections: ["feel"], section: "feel", job: "create" },
};
TABS.characters = TABS.animation as TaskTab;

/** The tab of a checklist tag; `undefined` for a tag no tab shows. */
export function taskTab(section: string | undefined): TaskTab | undefined {
  return section ? TABS[section] : undefined;
}

/** A tagged checklist item of a task still being built. */
export interface TaskAsk {
  task: Task;
  release: Release;
  /** 1-based, as `mosim task tick` numbers it. */
  n: number;
  item: ChecklistItem;
  tab: TaskTab;
}

/** Every tagged item of the unshipped releases' tasks that aren't done. */
export function taskAsks(state: ReleasesState | undefined): TaskAsk[] {
  const out: TaskAsk[] = [];
  for (const release of state?.releases ?? []) {
    if (release.status === "shipped") continue;
    for (const task of release.tasks) {
      if (task.status === "done") continue;
      task.checklist.forEach((item, i) => {
        const tab = taskTab(item.section);
        if (tab) out.push({ task, release, n: i + 1, item, tab });
      });
    }
  }
  return out;
}

/** Whether `ref` (`art:hero`) is named in the evidence: a whole token, not a prefix of another. */
export function names(evidence: string | null | undefined, ref: string): boolean {
  return (evidence ?? "")
    .split(/[\s,`]+/)
    .some((t) => t.replace(/[.;)]+$/, "").split("@")[0] === ref);
}

/** Where an agent gets one request in full and ticks it: a pointer, not the whole item. */
function askPointer(ask: TaskAsk): string {
  const { task, n } = ask;
  return `\`mosim task show ${task.id} ${n}\` prints it; \`mosim task show ${task.id}\` the whole task (what its build does with it, other tabs' items). When it's made, tick it with what you made: \`mosim task tick ${task.id} ${n} --evidence "<art:<id>, character:<id>, moment:<id>, a file…>"\`.`;
}

/**
 * What Make it types into Ask Mosim for one request: the user reads it and sends (or adds to it).
 * The selection (`askSelection`) carries the task and how to tick it.
 */
export function askPrompt(ask: TaskAsk): string {
  return `Make this ${ask.tab.label.toLowerCase()} request for "${ask.task.title}": ${ask.item.text}`;
}

/**
 * A request's card title and description: `Dragon master: a red dragon…` splits at its first
 * colon outside brackets and code when the name is short; anything else is all title.
 */
export function askTitle(text: string): { title: string; detail: string } {
  let depth = 0;
  let code = false;
  for (let i = 0; i < text.length && i <= TITLE_MAX; i++) {
    const c = text[i];
    if (c === "`") code = !code;
    else if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (c === ":" && depth === 0 && !code && text[i + 1] === " ") {
      const detail = text.slice(i + 2).trim();
      return {
        title: text.slice(0, i).trim(),
        detail: detail.charAt(0).toUpperCase() + detail.slice(1),
      };
    }
  }
  return { title: text, detail: "" };
}

const TITLE_MAX = 48;

/** The ref and dock chat of one task request (its own chat, not the task's build chat). */
export const askChat = (ask: TaskAsk) => `ask:${ask.task.id}/${ask.n}`;

/** A task request picked in its tab, as the dock's selection: the agent knows the task and item. */
export function askSelection(ask: TaskAsk) {
  const label = ask.item.text.length > 48 ? `${ask.item.text.slice(0, 47)}…` : ask.item.text;
  return {
    ref: `task:${ask.task.id}`,
    label,
    detail: `item ${ask.n} · ${ask.task.title}`,
    context: `task request \`${ask.task.id} ${ask.n}\` (${ask.tab.label}). ${askPointer(ask)}`,
    chat: askChat(ask),
    section: ask.tab.section,
    forTask: ask.task.id,
  };
}
