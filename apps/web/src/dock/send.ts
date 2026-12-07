import { toast } from "sonner";
import { startBuildAgent } from "@/areas/build/Agents";
import { pickBuildJob } from "@/areas/build/model";
import { rpc } from "@/data/core";
import type { SessionRecord } from "@/generated/SessionRecord";
import { startSession } from "../areas/shared/Session";
import type { Place } from "./place";
import { type Ask, chatKey, useDock } from "./store";

/**
 * A message ready to go: the short line typed in the agent's terminal (`text`) and, when there is
 * more, what the agent gets out of sight (`sent`: a job's task, comments; doc 31).
 */
export type Outgoing = Omit<Ask, "session" | "turn" | "at">;

export interface Target {
  project: string;
  /** The chat shown, and its session (missing: none yet). */
  chat: string;
  current: { id: string } | undefined;
  record: SessionRecord | undefined;
  place: Place;
  area: string;
  /** The release task a new session makes something for. */
  forTask?: string | undefined;
  /**
   * Starts the session for comments sent from here when the chat has none (the art agent on the image, the
   * board session…): its id, and whether it is new (a board session already working isn't).
   */
  start?: ((message: string) => Promise<{ id: string; fresh: boolean } | undefined>) | undefined;
}

const isRef = (c: string) => /^[a-z]+:/.test(c);

/** A session started from the dock is the shown chat's from now on. */
function adopt(t: Target, id: string) {
  const dock = useDock.getState();
  // A picked session is its own chat: the new one shows the same way.
  if (dock.pinned?.split("|")[1]?.startsWith("session:"))
    dock.show(chatKey(t.project, `session:${id}`, t.area));
  else dock.link(t.chat, id);
}

/**
 * Sends one message. One chat is one agent: it goes into the chat's session (typed into its CLI
 * even while it works, or resumed); a new session starts only when there is none, or `fresh`.
 * Art's Edit chat goes to the art agent; Build's asks run one of the target's jobs; comments with no
 * session yet start the one `start` picks. True when it went.
 */
export async function send(t: Target, ask: Outgoing, fresh = false): Promise<boolean> {
  const { project, current, record, place } = t;
  const message = ask.sent ?? ask.text;
  const at = Date.now();
  const add = (session: string, turn: number) =>
    useDock.getState().addAsk({ ...ask, session, turn, at });
  try {
    if (t.start && (!current || fresh)) {
      const started = await t.start(message);
      if (!started) return false;
      adopt(t, started.id);
      if (started.fresh) add(started.id, 1);
      return true;
    }
    // The art agent works on the image only in a chat its Edit button started (or that chat's
    // session after); every other ask goes to the chat's own agent.
    const goOn =
      place.art !== undefined &&
      current !== undefined &&
      !fresh &&
      record?.section === "art" &&
      record.item === place.art.id;
    const edit = ask.section === "art" && ask.job === "change" && (!current || fresh);
    if (place.art && (edit || goOn)) {
      const r = await rpc("art.change", {
        project,
        id: place.art.id,
        change: message,
        title: ask.text.slice(0, 80),
        ...(place.art.image ? { image: place.art.image } : {}),
        ...(goOn ? { session: current.id } : {}),
      });
      const same = r.id === current?.id;
      if (!same) adopt(t, r.id);
      add(r.id, same ? r.turns + 1 : 1);
      return true;
    }
    if (current && !fresh && (!record || record.cliSession)) {
      const r = await rpc("session.reply", {
        project,
        id: current.id,
        text: ask.text,
        ...(ask.sent && ask.sent !== ask.text ? { context: ask.sent } : {}),
        mentions: [...new Set([...(ask.mentions ?? []), ...ask.chips.filter(isRef)])],
      });
      add(current.id, r.turns + 1);
      return true;
    }
    const build = place.build;
    const pick = build ? pickBuildJob(message, build.view) : undefined;
    const started =
      build && pick
        ? await startBuildAgent(project, build.target, pick.job, {
            build: pick.build,
            note: message,
          })
        : await startSession({
            project,
            title: ask.text.slice(0, 80),
            item: t.chat,
            ...(t.forTask ? { forTask: t.forTask } : {}),
            request: {
              section: ask.section,
              job: ask.job,
              targets: ask.chips.filter((c) => c.includes(":") && !c.startsWith("art:")),
              task: message,
              attachments: ask.chips,
              mentions: [...new Set([...(ask.mentions ?? []), ...ask.chips.filter(isRef)])],
              checklist: [],
            },
          });
    if (!started) return false;
    adopt(t, started.id);
    add(started.id, 1);
    return true;
  } catch (error) {
    toast.error((error as Error).message);
    return false;
  }
}
