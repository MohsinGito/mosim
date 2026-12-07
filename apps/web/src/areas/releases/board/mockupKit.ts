/**
 * What lets the user talk about a mockup on a board by touching it: a small script added to the
 * mockup's page (the file on disk stays as the agent wrote it). While the mockup is open it
 * outlines what's under the pointer; a click on a part, or words highlighted, tells the board
 * what was touched, so the user's note goes to the agent naming exactly that part. Choices the
 * agent builds in (`data-mosim-ask` around `data-mosim-answer` buttons) keep the user's pick.
 */

import type { Box } from "@/comments";
import type { BoardItem } from "@/generated/BoardItem";

/** Every message between a mockup and its board carries this. */
export const KIT = "mosim-mockup";

/** A part of the mockup the user touched: an element, or words they highlighted. */
export interface Touched {
  /** A CSS path to the element (for words: the element holding them). */
  selector: string;
  /** Its tag, lower case (`button`). */
  tag: string;
  /** Its own words, short (empty for a picture or an empty box). */
  text: string;
  /** Its name for the eye: `aria-label`, `alt` or `title`. */
  label: string;
  /** The words they highlighted, when they did. */
  picked?: string;
  /** Where it is, in the mockup's own pixels. */
  box: Box;
}

/** From the mockup to the board. */
export type FromMockup =
  | { kit: typeof KIT; kind: "touch"; touched: Touched }
  | { kit: typeof KIT; kind: "answer"; ask: string; answers: string[] }
  | { kit: typeof KIT; kind: "close" };

/** What a mockup's choices hold now: each ask's picked answers (as the board item keeps them). */
export type Picked = NonNullable<BoardItem["picked"]>;

/** Reads a message from a mockup; null when it isn't one. */
export function readMessage(data: unknown): FromMockup | null {
  if (!data || typeof data !== "object") return null;
  const m = data as Record<string, unknown>;
  if (m.kit !== KIT) return null;
  if (m.kind === "close") return { kit: KIT, kind: "close" };
  if (m.kind === "answer" && typeof m.ask === "string" && Array.isArray(m.answers)) {
    const answers = m.answers.filter((a): a is string => typeof a === "string").map(clip);
    return { kit: KIT, kind: "answer", ask: clip(m.ask), answers };
  }
  if (m.kind === "touch" && m.touched && typeof m.touched === "object") {
    const t = m.touched as Record<string, unknown>;
    const b = (t.box ?? {}) as Record<string, unknown>;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0);
    const s = (v: unknown) => (typeof v === "string" ? clip(v) : "");
    const touched: Touched = {
      selector: s(t.selector),
      tag: s(t.tag).toLowerCase(),
      text: s(t.text),
      label: s(t.label),
      box: { x: n(b.x), y: n(b.y), w: Math.max(0, n(b.w)), h: Math.max(0, n(b.h)) },
    };
    if (typeof t.picked === "string" && t.picked.trim()) touched.picked = clip(t.picked);
    return { kit: KIT, kind: "touch", touched };
  }
  return null;
}

/** Longest text a message may carry (a mockup is the agent's page: nothing runs on long). */
const MAX = 300;
const clip = (s: string) => (s.length > MAX ? `${s.slice(0, MAX)}…` : s);

/** A mockup's picks with one ask's answers put in (none: that ask taken out). */
export function withAnswer(picked: Picked | undefined, ask: string, answers: string[]): Picked {
  const next = { ...(picked ?? {}) };
  if (answers.length) next[ask] = answers;
  else delete next[ask];
  return next;
}

/** Words that name an element for a person: `the "Buy" button`, `a picture "Boss"`. */
export function partName(t: Touched): string {
  const words = (t.label || t.text).replace(/\s+/g, " ").trim();
  const name = words.length > 40 ? `${words.slice(0, 40).trimEnd()}…` : words;
  const kind = KINDS[t.tag] ?? "part";
  return name ? `the "${name}" ${kind}` : `a ${kind}`;
}

const KINDS: Record<string, string> = {
  button: "button",
  a: "link",
  img: "picture",
  svg: "drawing",
  input: "field",
  select: "list",
  textarea: "field",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  p: "paragraph",
  li: "list item",
  td: "table cell",
  th: "table heading",
  span: "text",
  label: "label",
};

/** The words a note on a mockup part goes to the agent with: what was touched, and where. */
export function touchWords(
  t: Touched,
  mockup: { file: string; id: string; size: [number, number] },
): { what: string; detail: string[] } {
  const what = t.picked ? `the words "${short(t.picked)}"` : partName(t);
  const detail = [`Mockup file \`${mockup.file}\` (board item \`${mockup.id}\`).`];
  detail.push(
    t.picked
      ? `Highlighted words: "${t.picked}", inside \`${t.selector}\`.`
      : `Element \`${t.selector}\` (${t.tag})${t.text ? `, its words: "${short(t.text)}"` : ""}.`,
  );
  const [w, h] = mockup.size;
  const b = t.box;
  detail.push(
    `At x ${b.x}–${b.x + b.w}, y ${b.y}–${b.y + b.h} of the ${w}×${h} px mockup (from the top-left).`,
  );
  return { what, detail };
}

const short = (s: string) => (s.length > 80 ? `${s.slice(0, 80).trimEnd()}…` : s);

/** A mockup's picks as a `<script>` the kit reads at start (safe inside the page). */
function pickedJson(picked: Picked): string {
  return JSON.stringify(picked).replace(/</g, "\\u003c");
}

/**
 * The kit, as one inline `<script>` for the end of a mockup page. `picked` shows the user's
 * earlier picks. It does nothing until the board says the mockup is open.
 */
export function kitScript(picked: Picked = {}): string {
  return `<script data-mosim-kit>(${kit.toString()})(${JSON.stringify(KIT)},${pickedJson(picked)})</script>`;
}

/**
 * Runs inside the mockup's page (sandboxed, no network, no access to Mosim): it only reads the
 * page and posts to the board. Kept as plain browser code, with nothing from outside it.
 */
function kit(KEY: string, picked: Record<string, string[]>) {
  let open = false;
  let hover: HTMLDivElement | null = null;
  let swallow = false;
  const post = (msg: Record<string, unknown>) => parent.postMessage({ kit: KEY, ...msg }, "*");

  const askOf = (el: Element) => el.closest("[data-mosim-ask]");
  const answerOf = (el: Element) =>
    (el.getAttribute("data-mosim-answer") || el.textContent || "").trim();
  const show = () => {
    for (const scope of document.querySelectorAll("[data-mosim-ask]")) {
      const chosen = picked[scope.getAttribute("data-mosim-ask") || ""] || [];
      for (const a of scope.querySelectorAll("[data-mosim-answer]")) {
        if (askOf(a) !== scope) continue;
        const on = chosen.includes(answerOf(a));
        a.toggleAttribute("data-picked", on);
        a.setAttribute("aria-pressed", on ? "true" : "false");
      }
    }
  };

  const ours = (el: Element | null) => !!el?.closest("[data-mosim-ui]");
  /** A field the user types or picks in: it works as it is, it isn't pointed at. */
  const field = (el: Element) => !!el.closest("input,select,textarea,[contenteditable='true']");

  const selectorOf = (el: Element): string => {
    const parts: string[] = [];
    let at: Element | null = el;
    while (at && at !== document.body && at !== document.documentElement && parts.length < 6) {
      if (at.id && /^[A-Za-z][\w-]*$/.test(at.id)) {
        parts.unshift(`#${at.id}`);
        break;
      }
      const tag = at.tagName.toLowerCase();
      const parentEl: Element | null = at.parentElement;
      const same = parentEl
        ? Array.from(parentEl.children).filter((c) => c.tagName === at?.tagName)
        : [];
      parts.unshift(same.length > 1 ? `${tag}:nth-of-type(${same.indexOf(at) + 1})` : tag);
      at = parentEl;
    }
    return parts.join(" > ") || "body";
  };
  const boxOf = (r: DOMRect) => ({ x: r.left, y: r.top, w: r.width, h: r.height });
  const describe = (el: Element, r: DOMRect, words?: string) => ({
    selector: selectorOf(el),
    tag: el.tagName.toLowerCase(),
    text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200),
    label: (
      el.getAttribute("aria-label") ||
      el.getAttribute("alt") ||
      el.getAttribute("title") ||
      ""
    ).trim(),
    ...(words ? { picked: words } : {}),
    box: boxOf(r),
  });

  const outline = (r: DOMRect | null) => {
    if (!r) {
      hover?.remove();
      hover = null;
      return;
    }
    if (!hover) {
      hover = document.createElement("div");
      hover.setAttribute("data-mosim-ui", "");
      hover.style.cssText =
        "position:fixed;pointer-events:none;z-index:2147483647;outline:2px solid #8b7cf6;outline-offset:1px;border-radius:2px;background:rgba(139,124,246,.08)";
      document.documentElement.appendChild(hover);
    }
    Object.assign(hover.style, {
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
  };

  document.addEventListener(
    "pointermove",
    (e) => {
      if (!open) return;
      const el = e.target instanceof Element ? e.target : null;
      if (!el || ours(el) || field(el) || el === document.documentElement) return outline(null);
      outline(el.getBoundingClientRect());
    },
    true,
  );
  document.addEventListener("pointerleave", () => outline(null), true);

  // Words highlighted: point at them (the click that ends the drag is theirs, not a part's).
  document.addEventListener(
    "pointerup",
    () => {
      if (!open) return;
      setTimeout(() => {
        const sel = document.getSelection();
        const words = sel ? sel.toString().replace(/\s+/g, " ").trim() : "";
        if (!sel || sel.isCollapsed || !words || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        const node = range.commonAncestorContainer;
        const el = node instanceof Element ? node : node.parentElement;
        if (!el || ours(el) || field(el)) return;
        swallow = true;
        setTimeout(() => {
          swallow = false;
        }, 0);
        post({ kind: "touch", touched: describe(el, range.getBoundingClientRect(), words) });
      }, 0);
    },
    true,
  );

  document.addEventListener(
    "click",
    (e) => {
      if (!open) return;
      const el = e.target instanceof Element ? e.target : null;
      if (!el || ours(el) || field(el)) return;
      e.preventDefault();
      e.stopPropagation();
      if (swallow) return;
      const answer = el.closest("[data-mosim-answer]");
      const scope = answer && askOf(answer);
      if (answer && scope) {
        const ask = scope.getAttribute("data-mosim-ask") || "";
        const value = answerOf(answer);
        const now = picked[ask] || [];
        const many = scope.hasAttribute("data-mosim-many");
        const next = now.includes(value)
          ? now.filter((a) => a !== value)
          : many
            ? [...now, value]
            : [value];
        picked = { ...picked, [ask]: next };
        show();
        post({ kind: "answer", ask, answers: next });
        return;
      }
      post({ kind: "touch", touched: describe(el, el.getBoundingClientRect()) });
    },
    true,
  );

  document.addEventListener(
    "keydown",
    (e) => {
      if (open && e.key === "Escape") post({ kind: "close" });
    },
    true,
  );

  window.addEventListener("message", (e) => {
    if (e.source !== parent) return;
    const m = e.data;
    if (!m || m.kit !== KEY) return;
    if (m.kind === "picked" && m.picked && typeof m.picked === "object") {
      picked = m.picked;
      show();
      return;
    }
    if (m.kind !== "open") return;
    open = !!m.open;
    if (!open) {
      outline(null);
      document.getSelection()?.removeAllRanges();
    }
  });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", show);
  else show();
}
