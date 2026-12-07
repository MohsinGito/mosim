import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { type ITheme, Terminal as XTerm } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { readCopied } from "@/areas/releases/board/refer";
import { deliver } from "@/comments/deliver";
import { itemRef, MOSIM_FILE, MOSIM_REF, useResolveFile } from "@/data/attach";
import { core, rpc } from "@/data/core";
import { useProject, useProjectId, useSessions } from "@/data/project";
import { Button, droppedFiles } from "@/kit";
import { shellPath } from "@/lib/shell";
import { cn } from "@/lib/utils";

/** Drags a terminal takes: files from disk, and the game's own files. */
const TAKES = ["Files", MOSIM_REF, MOSIM_FILE];

/** xterm colours from the app's tokens, so both themes match (no raw colours here). */
function themeFromTokens(): ITheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return {
    background: v("--bg-2"),
    foreground: v("--fg"),
    cursor: v("--accent"),
    cursorAccent: v("--bg-2"),
    selectionBackground: v("--surface-3"),
    black: v("--surface-3"),
    brightBlack: v("--faint"),
    red: v("--bad"),
    brightRed: v("--bad"),
    green: v("--ok"),
    brightGreen: v("--ok"),
    yellow: v("--warn"),
    brightYellow: v("--warn"),
    blue: v("--info"),
    brightBlue: v("--info"),
    magenta: v("--iris"),
    brightMagenta: v("--iris-2"),
    cyan: v("--chart-3"),
    brightCyan: v("--chart-3"),
    white: v("--muted"),
    brightWhite: v("--fg"),
  };
}

function createTerm(input: boolean): { term: XTerm; fit: FitAddon; stopTheme: () => void } {
  const css = getComputedStyle(document.documentElement);
  const term = new XTerm({
    theme: themeFromTokens(),
    fontFamily: css.getPropertyValue("--font-mono").trim() || "monospace",
    fontSize: 12,
    cursorBlink: input,
    disableStdin: !input,
    scrollback: 10000,
    // The Unicode 11 widths (emoji, CJK) are a proposed API; the core's emulator uses them too,
    // so both agree on where each character sits.
    allowProposedApi: true,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  // Follow theme changes (dark/light) on the root element.
  const themeWatch = new MutationObserver(() => {
    term.options.theme = themeFromTokens();
  });
  themeWatch.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme"],
  });
  return { term, fit, stopTheme: () => themeWatch.disconnect() };
}

/** A place on screen that shows a PTY. */
interface View {
  host: HTMLDivElement;
  setOwned: (owned: boolean) => void;
}

/**
 * One xterm per PTY in this window, however many places show it (the Agents tab, the dock, a
 * Start step, a kept-alive area). The PTY has one size and one screen, so one view at a time
 * holds the terminal: the last one the user showed or clicked. The others offer to take it.
 */
interface Live {
  term: XTerm;
  fit: FitAddon;
  /** The element xterm draws in; moved into the owning view's host. */
  el: HTMLDivElement;
  views: Set<View>;
  owner: View | null;
  /** The last size sent to the PTY. */
  sent: string;
  fitTimer: ReturnType<typeof setTimeout> | undefined;
  disposeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Puts the terminal in a host (xterm measures its cells when it opens, so it opens there). */
  place: (host: HTMLDivElement) => void;
  close: () => void;
}

const live = new Map<string, Live>();

/**
 * The rows on a terminal's screen now (not its scrollback), as text, when this window shows it;
 * null when it doesn't. Comments (doc 32) look here for their tags at the CLI's prompt.
 */
export function screenRows(pty: string): string[] | null {
  const entry = live.get(pty);
  if (!entry) return null;
  const buf = entry.term.buffer.active;
  const rows: string[] = [];
  for (let y = 0; y < entry.term.rows; y++) {
    rows.push(buf.getLine(buf.baseY + y)?.translateToString(true) ?? "");
  }
  return rows;
}

/** A view shows if it has a size and isn't under `display: none` or `content-visibility: hidden`. */
function visible(view: View): boolean {
  const h = view.host;
  return h.isConnected && h.clientWidth > 0 && h.clientHeight > 0 && h.checkVisibility();
}

function liveFor(pty: string): Live {
  const found = live.get(pty);
  if (found) return found;
  const { term, fit, stopTheme } = createTerm(true);
  const el = document.createElement("div");
  el.className = "h-full w-full";
  let detach: (() => void) | null = null;
  const attach = () =>
    core.attachPty(pty, (data, reset, drawn) => {
      // A fresh stream (first attach, reconnect, or fallen behind): the core's state of the
      // terminal replaces ours. Output is acked once drawn (the core's flow control).
      if (reset) term.reset();
      term.write(data, drawn);
    });
  // Ctrl+B (0x02) is dropped: in Claude Code it moves the whole conversation into its own
  // background daemon, which then holds it, so Mosim's `--resume` is refused afterwards.
  const input = term.onData((d) => {
    const typed = d.replaceAll("\x02", "");
    if (typed) core.writePty(pty, typed);
  });
  const entry: Live = {
    term,
    fit,
    el,
    views: new Set(),
    owner: null,
    sent: "",
    fitTimer: undefined,
    disposeTimer: undefined,
    place: (host) => {
      if (el.parentElement !== host) host.appendChild(el);
      if (detach) return;
      term.open(el);
      // The core's snapshot is drawn at the PTY's size; fit first so a matching size shows it
      // exactly (a different one is sent next, and the CLI redraws at it).
      try {
        fit.fit();
      } catch {}
      detach = attach();
    },
    close: () => {
      clearTimeout(entry.fitTimer);
      stopTheme();
      input.dispose();
      detach?.();
      term.dispose();
      el.remove();
    },
  };
  live.set(pty, entry);
  return entry;
}

/**
 * Fits the terminal to its owner and tells the PTY, once the layout settles: each new size makes
 * the CLI redraw its whole screen, so a panel drag must not send one per frame.
 */
function scheduleFit(pty: string, entry: Live, force = false) {
  clearTimeout(entry.fitTimer);
  entry.fitTimer = setTimeout(() => {
    const owner = entry.owner;
    if (!owner || !visible(owner)) return;
    try {
      entry.fit.fit();
    } catch {
      return;
    }
    const { cols, rows } = entry.term;
    const key = `${cols}x${rows}`;
    if (cols < 2 || (key === entry.sent && !force)) return;
    entry.sent = key;
    void rpc("pty.resize", { id: pty, cols, rows }).catch(() => {});
  }, 60);
}

/** Moves the terminal into this view (if it shows) and sizes the PTY to it. */
function claim(pty: string, entry: Live, view: View) {
  if (!visible(view)) return;
  if (entry.owner !== view) {
    entry.owner?.setOwned(false);
    entry.owner = view;
    view.setOwned(true);
    entry.place(view.host);
  }
  // Another window may have sized the PTY meanwhile: send the size even if unchanged here.
  scheduleFit(pty, entry, true);
}

/** This view stopped showing or left: another shown view takes the terminal, if any. */
function release(pty: string, entry: Live, view: View) {
  if (entry.owner !== view) return;
  const next = [...entry.views].reverse().find((v) => v !== view && visible(v));
  if (next) {
    claim(pty, entry, next);
  } else if (!entry.views.has(view)) {
    view.setOwned(false);
    entry.owner = null;
    entry.el.remove();
  }
}

/**
 * A real terminal (doc 10 Terminals, doc 11 `pty`). With `pty` it streams that daemon PTY and
 * types into it, sizing the PTY to fit; with `text` it shows saved output, read-only.
 */
export function Xterm(props: {
  pty?: string;
  text?: string;
  /** Take the keyboard when it opens. */
  focus?: boolean;
  className?: string;
}) {
  return props.pty !== undefined ? (
    <PtyXterm pty={props.pty} focus={props.focus ?? false} className={props.className} />
  ) : (
    <TextXterm text={props.text ?? ""} className={props.className} />
  );
}

function TextXterm({ text, className }: { text: string; className: string | undefined }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const { term, fit, stopTheme } = createTerm(false);
    term.open(el);
    term.write(text);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (el.clientWidth === 0 || el.clientHeight === 0) return;
        try {
          fit.fit();
        } catch {}
      }, 60);
    });
    observer.observe(el);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
      stopTheme();
      term.dispose();
    };
  }, [text]);
  return (
    <section aria-label="Terminal" className={cn("min-h-0 bg-bg-2 p-2", className)}>
      <div ref={host} className="h-full w-full" />
    </section>
  );
}

function PtyXterm({
  pty,
  focus,
  className,
}: {
  pty: string;
  focus: boolean;
  className: string | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [owned, setOwned] = useState(true);
  const resolveFile = useResolveFile();
  const root = useProject()?.root;
  /** The full path of a game file dragged in (from the Code area or an art image), if one was. */
  const projectPath = (data: DataTransfer): string | null => {
    const ref = data.getData(MOSIM_REF);
    const rel = ref.startsWith("file:") ? ref.slice(5) : data.getData(MOSIM_FILE);
    if (!rel) return null;
    if (rel.startsWith("/") || !root) return rel;
    return `${root.replace(/[/\\]+$/, "")}/${rel}`;
  };
  const [dragOver, setDragOver] = useState(false);
  const project = useProjectId();
  const sessions = useSessions();
  /** The agent session this terminal runs, when it runs one (`s-<id>`). */
  const session = pty.startsWith("s-") ? pty.slice(2) : null;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const entry = liveFor(pty);
    clearTimeout(entry.disposeTimer);
    const view: View = { host: el, setOwned };
    entry.views.add(view);
    if (!entry.owner || !visible(entry.owner)) claim(pty, entry, view);
    else setOwned(false);
    if (focus && entry.owner === view) entry.term.focus();
    // Fonts change the cell size: fit again once the web font has loaded.
    void document.fonts.ready.then(() => {
      if (entry.owner === view) scheduleFit(pty, entry, true);
    });
    const resized = new ResizeObserver(() => {
      if (entry.owner === view) scheduleFit(pty, entry);
      else if (!entry.owner || !visible(entry.owner)) claim(pty, entry, view);
    });
    resized.observe(el);
    // Shown again (an area or tab switched back) takes the terminal; hidden hands it on.
    const shown = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) claim(pty, entry, view);
      else release(pty, entry, view);
    });
    shown.observe(el);
    const take = () => claim(pty, entry, view);
    el.addEventListener("pointerdown", take);
    el.addEventListener("focusin", take);
    return () => {
      resized.disconnect();
      shown.disconnect();
      el.removeEventListener("pointerdown", take);
      el.removeEventListener("focusin", take);
      entry.views.delete(view);
      release(pty, entry, view);
      if (entry.views.size === 0) {
        // Kept a moment, so a view that re-mounts (a tab switch) doesn't replay the scrollback.
        entry.disposeTimer = setTimeout(() => {
          if (entry.views.size > 0) return;
          live.delete(pty);
          entry.close();
        }, 3000);
      }
    };
  }, [pty, focus]);

  /**
   * Types the dropped files' paths at the prompt, as a paste (so agent CLIs see a drop): files
   * from disk, or the game's own files dragged from the Code area (`file:<path>`).
   */
  const drop = async (data: DataTransfer) => {
    const term = live.get(pty)?.term;
    const item = itemRef(data.getData(MOSIM_REF));
    if (item) {
      term?.paste(`@${item} `);
      term?.focus();
      return;
    }
    const game = projectPath(data);
    const [files, folders] = droppedFiles(data);
    const paths = game
      ? [game]
      : await Promise.all(files.map((f, i) => resolveFile(f, folders[i] ?? false)));
    const typed = paths.flatMap((p) => (p ? [shellPath(p)] : []));
    if (typed.length === 0) return;
    term?.paste(`${typed.join(" ")} `);
    term?.focus();
  };

  return (
    <section
      aria-label="Terminal"
      className={cn(
        "relative min-h-0 bg-bg-2 p-2",
        dragOver && "outline-2 -outline-offset-2 outline-iris outline-dashed",
        className,
      )}
      onPasteCapture={(e) => {
        // Items copied off a board go to the agent as a reference: a short `[Ref n]` at the
        // prompt, and which items they are with the message (like a comment).
        const copied = readCopied(e.clipboardData.getData("text/plain"));
        const ref = copied?.project === project ? copied.ref : undefined;
        if (!ref || !session || !project) return;
        e.preventDefault();
        e.stopPropagation();
        const record = sessions?.find((r) => r.id === session);
        deliver(project, record, session, { ...ref, id: `paste-${Date.now()}` })
          .then(() => live.get(pty)?.term.focus())
          .catch((err: Error) => toast.error(err.message));
      }}
      onDragOver={(e) => {
        if (!TAKES.some((t) => e.dataTransfer.types.includes(t))) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
      }}
      onDrop={(e) => {
        setDragOver(false);
        const data = e.dataTransfer;
        if (data.files.length === 0 && !projectPath(data) && !itemRef(data.getData(MOSIM_REF)))
          return;
        e.preventDefault();
        void drop(data);
      }}
    >
      <div ref={host} className="h-full w-full" />
      {owned ? null : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs text-muted">
          <span>This terminal is open in another panel.</span>
          <Button
            size="sm"
            onClick={() => {
              const entry = live.get(pty);
              const el = host.current;
              if (!entry || !el) return;
              const view = [...entry.views].find((v) => v.host === el);
              if (view) claim(pty, entry, view);
              entry.term.focus();
            }}
          >
            Show it here
          </Button>
        </div>
      )}
    </section>
  );
}
