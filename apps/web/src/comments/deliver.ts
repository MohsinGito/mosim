import { toast } from "sonner";
import { screenRows } from "@/areas/shared/Xterm";
import { core, rpc } from "@/data/core";
import type { CommentAbout } from "@/generated/CommentAbout";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Comment } from "./model";
import { onScreen, tagOf, untypeKeys } from "./prompt";
import { type Open, useComments } from "./store";

/** A session's terminal (`s-<id>`). */
const ptyOf = (session: string) => `s-${session}`;

/** What a comment is about, for Mosim to word for the agent. */
function about(c: Pick<Comment, "text" | "surface" | "resolved" | "ref">): CommentAbout {
  return {
    words: c.text,
    surface: c.surface,
    ...(c.resolved.what ? { what: c.resolved.what } : {}),
    detail: c.resolved.detail,
    ...(c.ref ? { reference: true } : {}),
  };
}

/**
 * Hands one comment to a session's agent (doc 32): its tag is typed at the prompt, and what it
 * is about waits for the message that keeps the tag (`session.comment`). A CLI with no prompt
 * hook gets it all typed.
 */
export async function deliver(
  project: string,
  record: SessionRecord | undefined,
  session: string,
  comment: Comment,
): Promise<void> {
  const st = useComments.getState();
  const n = st.next(session);
  const line = tagOf(n, comment.ref);
  const r = await rpc("session.comment", {
    project,
    id: session,
    n,
    comment: about(comment),
    mentions: comment.resolved.refs,
    pictures: comment.pictures ?? [],
    ...(comment.frame !== undefined ? { frame: comment.frame } : {}),
  });
  const { pictures: _sent, frame: _frame, ...kept } = comment;
  st.put({
    ...kept,
    project,
    session,
    n,
    prompts: record?.prompts ?? 0,
    turns: record?.turns ?? 0,
    typed: !r.hidden,
    seen: false,
    missing: 0,
  });
  // Typed at the prompt, not sent: the user adds to it and presses Enter. The core types it
  // once the CLI's prompt takes input.
  await rpc("pty.type", {
    id: ptyOf(session),
    text: r.hidden ? ` ${line}` : ` ${line}\n${r.text}\n`,
    submit: false,
  });
}

/** Changes a comment's words: the agent gets the new ones (its tag at the prompt stays). */
export async function editComment(id: string, text: string): Promise<void> {
  const c = useComments.getState().open[id];
  const words = text.trim();
  if (!c || !words) return;
  useComments.getState().patch(id, { text: words });
  try {
    await rpc("session.comment", {
      project: c.project,
      id: c.session,
      n: c.n,
      comment: about({ ...c, text: words }),
      mentions: c.resolved.refs,
      pictures: [],
    });
  } catch (e) {
    toast.error((e as Error).message);
  }
}

/**
 * Takes a comment back: it goes nowhere, and its tag is deleted at the prompt when that's
 * certain not to touch the user's own words (else they're asked to delete it there).
 */
export async function removeComment(id: string): Promise<void> {
  const c = useComments.getState().open[id];
  if (!c) return;
  useComments.getState().drop(id);
  try {
    await rpc("session.comment", {
      project: c.project,
      id: c.session,
      n: c.n,
      mentions: [],
      pictures: [],
    });
  } catch (e) {
    toast.error((e as Error).message);
  }
  const rows = screenRows(ptyOf(c.session));
  const tag = tagOf(c.n, c.ref);
  const keys = !c.typed && rows ? untypeKeys(rows, tag) : null;
  if (keys) core.writePty(ptyOf(c.session), keys);
  else if (rows && onScreen(rows, tag))
    toast(`Delete ${tag} in the agent's box too: your words follow it there.`);
}

/**
 * Keeps Mosim's comments and the prompts the same (doc 32): a comment whose message went
 * (the session's prompt count grew; its turns, for a CLI with no prompt hook) is done; one whose tag was deleted at a waiting prompt is
 * dropped. Run each time the sessions change, and every so often for the screens.
 */
export function syncComments(sessions: readonly SessionRecord[] | undefined): void {
  const st = useComments.getState();
  for (const c of Object.values(st.open)) {
    const record = sessions?.find((s) => s.id === c.session);
    const went = record && (record.prompts > c.prompts || (c.typed && record.turns > c.turns));
    if (!record || record.removed || went) {
      st.drop(c.id);
      continue;
    }
    // A working agent's screen may hide its prompt (a question, a permission ask).
    if (record.status !== "waiting") continue;
    const rows = screenRows(ptyOf(c.session));
    if (!rows) continue;
    if (onScreen(rows, tagOf(c.n, c.ref))) {
      if (!c.seen || c.missing) st.patch(c.id, { seen: true, missing: 0 });
    } else if (c.seen) {
      if (c.missing + 1 >= 2) dropDeleted(c);
      else st.patch(c.id, { missing: c.missing + 1 });
    }
  }
}

/** A comment whose tag was deleted at the prompt: it goes nowhere. */
function dropDeleted(c: Open) {
  useComments.getState().drop(c.id);
  void rpc("session.comment", {
    project: c.project,
    id: c.session,
    n: c.n,
    mentions: [],
    pictures: [],
  }).catch(() => {});
}
