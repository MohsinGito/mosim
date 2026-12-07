import type { Comment } from "@/comments/model";
import { useComments } from "@/comments/store";
import type { Board } from "@/generated/Board";
import type { BoardItem } from "@/generated/BoardItem";
import { itemName } from "../pointing";
import type { PlanBoardState } from "./state";

/** One board item for the agent: its id, kind, name, and its file when it has one. */
function itemLine(item: BoardItem, dir: string): string {
  const name = itemName(item);
  const parts = [`\`${item.id}\` (${item.type})`];
  if (name) parts.push(`"${name}"`);
  if (item.type === "arrow" && item.from && item.to)
    parts.push(`from \`${item.from}\` to \`${item.to}\``);
  if (item.src) parts.push(`file \`${dir}/${item.src}\``);
  return parts.join(" ");
}

/** A reference (`[Ref n]`) to items on a board: which items, and the board to read them from. */
export type BoardRef = Omit<Comment, "id">;

/** A reference to items `ids` on board `key`; null when none of them is there. */
export function boardRef(board: Board, key: string, ids: readonly string[]): BoardRef | null {
  const items = board.items.filter((i) => ids.includes(i.id));
  const first = items[0];
  if (!first) return null;
  const name = itemName(first);
  const what =
    items.length === 1 ? (name ? `"${name}"` : `a ${first.type}`) : `${items.length} board items`;
  return {
    text: "",
    ref: true,
    surface: key.startsWith("v") ? "the release board" : "the session board",
    resolved: {
      what,
      detail: [
        `Board \`${board.dir}/\` (\`mosim board status ${key}\`):`,
        ...items.map((i) => `  - ${itemLine(i, board.dir)}`),
      ],
      refs: [],
    },
    at: { key: `board:${key}`, box: { x: 0, y: 0, w: 0, h: 0 } },
  };
}

/**
 * Puts what's picked on a board in the chat as a reference (`[Ref n]`), the way a comment goes:
 * the tag is typed at the prompt, and which items they are (with the board to read them from)
 * goes to the agent with the message.
 */
export function referPicks(plan: PlanBoardState): void {
  const ref = boardRef(plan.board, plan.key, plan.picks);
  if (ref) useComments.getState().add(ref);
}

/**
 * What items copied off a board look like on the clipboard: this, then `Copied` as JSON. Pasted
 * on any board of the same game, they come as copies; pasted in an agent's terminal, as a
 * reference (`ref`).
 */
export const COPIED = "mosim-board-items:";

/** Items copied off a board. */
export interface Copied {
  project: string;
  board: string;
  ids: string[];
  /** The picked items as a reference, for an agent's terminal. */
  ref?: BoardRef;
}

/** What a board copied to the clipboard (the clipboard's text), or null when it's something else. */
export function readCopied(text: string): Copied | null {
  if (!text.startsWith(COPIED)) return null;
  try {
    const c = JSON.parse(text.slice(COPIED.length)) as Partial<Copied>;
    if (typeof c.project !== "string" || typeof c.board !== "string" || !Array.isArray(c.ids))
      return null;
    return {
      project: c.project,
      board: c.board,
      ids: c.ids.filter((i) => typeof i === "string"),
      ...(c.ref && typeof c.ref === "object" ? { ref: c.ref } : {}),
    };
  } catch {
    return null;
  }
}
