import {
  type Dispatch,
  forwardRef,
  type SetStateAction,
  type TextareaHTMLAttributes,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { type Mention, MentionMenu, mentionAt, type SearchMentions } from "./MentionMenu";

/**
 * A file, folder or project item in a prompt. The text shows `@label`; what is sent has the full
 * `path` in its place, or the item's `ref` (`promptText`). A file with no `path` yet is still
 * being saved.
 */
export interface PromptFile {
  label: string;
  path?: string;
  /** An item picked with `@` (`task:shop`): the agent is told what it is. */
  ref?: string;
}

/** Where a dropped file lives: its absolute path, a promise of one (saved first), or `null` to skip it. */
export type ResolveFile = (file: File, folder: boolean) => string | null | Promise<string | null>;

export interface PromptInputHandle {
  /** Adds files at the caret, as if dropped there. */
  addFiles(files: File[], folders?: boolean[]): void;
  /** Adds files the app already knows the full path of (an art image dragged in), at the caret. */
  addPaths(paths: { name: string; path: string }[]): void;
  /** Attaches a project item (one dragged in), at the caret. */
  addMention(mention: Mention): void;
  /** Types `@` at the caret, which opens the picker of the project's items. */
  startMention(): void;
  focus(): void;
}

type Props = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange"> & {
  value: string;
  onChange: (value: string) => void;
  files: PromptFile[];
  onFilesChange: Dispatch<SetStateAction<PromptFile[]>>;
  resolveFile: ResolveFile;
  /** No border or background of its own (it sits in a composer that has them). */
  bare?: boolean;
  /** Typing `@` opens a picker of what this finds (the project's items). */
  searchMentions?: SearchMentions | undefined;
  /** Grows with its text from `rows` up to this many lines, then scrolls. */
  maxRows?: number;
};

const field =
  "w-full rounded-[var(--radius-control)] border border-line bg-surface-2 shadow-raised transition-colors duration-[var(--dur-fast)] hover:border-line-2 focus-within:border-[color-mix(in_srgb,var(--accent)_60%,var(--line-2))]";
// The textarea and the highlight layer under it must lay text out identically.
const text =
  "m-0 w-full resize-none border border-transparent px-2.5 py-2 font-[inherit] text-base leading-5 whitespace-pre-wrap break-words [scrollbar-gutter:stable]";

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches every `@label` of `files`, longest first so `@a.png` never eats `@a.png.bak`. */
function tokenPattern(files: PromptFile[]): RegExp | null {
  if (files.length === 0) return null;
  const labels = files.map((f) => f.label).sort((a, b) => b.length - a.length);
  return new RegExp(`@(?:${labels.map(escapeRegExp).join("|")})`, "g");
}

/** One mentioned item as sent: `label<TAB>ref`, so the agent's list names it by its `@label`. */
export function mentionEntry(ref: string, label: string): string {
  return `${label}\t${ref}`;
}

/** A path as the agent should read it: quoted when it has spaces. */
function quotePath(path: string): string {
  return /\s/.test(path) ? `"${path}"` : path;
}

/**
 * What a prompt sends: the text with each file's `@label` replaced by its full path (an item's
 * `@label` stays: the agent's Mentioned list says what each `@label` is), the paths and the items
 * (`label<TAB>ref`, see `mentionEntry`) it still mentions (a token deleted from the text is no
 * longer attached), and the words without them.
 */
export function promptText(
  value: string,
  files: PromptFile[],
): { text: string; paths: string[]; refs: string[]; words: string } {
  const pattern = tokenPattern(files);
  if (!pattern) return { text: value, paths: [], refs: [], words: value };
  const byLabel = new Map(files.map((f) => [`@${f.label}`, f]));
  const paths: string[] = [];
  const refs: string[] = [];
  const text = value.replace(pattern, (token) => {
    const f = byLabel.get(token);
    if (f?.ref) {
      const entry = mentionEntry(f.ref, f.label);
      if (!refs.includes(entry)) refs.push(entry);
      return token;
    }
    if (!f?.path) return token;
    if (!paths.includes(f.path)) paths.push(f.path);
    return quotePath(f.path);
  });
  const words = value
    .replace(pattern, (token) => {
      const f = byLabel.get(token);
      return f?.path || f?.ref ? "" : token;
    })
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return { text, paths, refs, words };
}

/** Whether every file the text mentions has been saved. */
export function promptReady(value: string, files: PromptFile[]): boolean {
  return files.every(
    (f) => f.path !== undefined || f.ref !== undefined || !value.includes(`@${f.label}`),
  );
}

/** A token label from an item's title: one line, short. */
function mentionLabel(label: string): string {
  const one = label.replace(/\s+/g, " ").trim();
  return one.length > 40 ? `${one.slice(0, 39).trimEnd()}…` : one;
}

/** A label no other file uses: the name, then `parent/name`, then `name~2`… */
function uniqueLabel(path: string | undefined, name: string, taken: PromptFile[]): string {
  // The same file (or item) added again keeps its label; one still being saved never shares one.
  const free = (l: string) =>
    !taken.some((f) => f.label === l && (path === undefined || (f.path ?? f.ref) !== path));
  if (free(name)) return name;
  const parent = path?.split(/[/\\]/).at(-2);
  if (parent && free(`${parent}/${name}`)) return `${parent}/${name}`;
  for (let n = 2; ; n++) if (free(`${name}~${n}`)) return `${name}~${n}`;
}

/**
 * The one field for anything sent to an agent. Drop (or paste) files, images, apps or folders
 * onto it: each shows as a highlighted `@name` in the text, and the agent gets its full path.
 * With `searchMentions`, typing `@` opens a picker of the project's items (tasks, screens,
 * moves, feel…): a picked one shows as `@its title` and the agent is told what it is. Esc
 * closes the picker and leaves the text as typed.
 */
export const PromptInput = forwardRef<PromptInputHandle, Props>(function PromptInput(
  {
    value,
    onChange,
    files,
    onFilesChange,
    resolveFile,
    bare,
    searchMentions,
    maxRows,
    className,
    onKeyDown,
    onFocus,
    onBlur,
    onPaste,
    onScroll,
    ...rest
  },
  ref,
) {
  const area = useRef<HTMLTextAreaElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  // Fit the text: `rows` lines at least (its own height), `maxRows` at most.
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again as the text changes
  useLayoutEffect(() => {
    const el = area.current;
    if (!el || !maxRows) return;
    el.style.height = "";
    const style = getComputedStyle(el);
    const border = el.offsetHeight - el.clientHeight;
    const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    const most = (Number.parseFloat(style.lineHeight) || 20) * maxRows + padding + border;
    const want = el.scrollHeight + border;
    if (want > el.offsetHeight) el.style.height = `${Math.min(want, most)}px`;
  }, [value, maxRows]);
  const [dragOver, setDragOver] = useState(false);
  const [caret, setCaretAt] = useState(0);
  const [focused, setFocused] = useState(false);
  // The `@` Esc closed: it stays plain text.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [results, setResults] = useState<Mention[]>([]);
  const typing =
    searchMentions && focused
      ? mentionAt(
          value,
          caret,
          files.map((f) => f.label),
        )
      : null;
  // A search with a space in it that finds nothing was just words.
  const mention =
    typing && typing.at !== dismissed && !(results.length === 0 && /\s/.test(typing.query))
      ? typing
      : null;
  // A new `@` starts with nothing found yet.
  const typingAt = typing?.at;
  useEffect(() => {
    if (typingAt === undefined) setResults([]);
  }, [typingAt]);
  const onResults = useCallback((r: Mention[]) => {
    setResults(r);
    setActive(0);
  }, []);

  const setCaret = (at: number) =>
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(at, at);
    });

  /**
   * Puts a `@label` token for each file or item at the caret (or over `range`, the `@query`
   * being typed); a path still being saved fills in later.
   */
  const insert = (
    list: { name: string; resolved: string | Promise<string | null>; ref?: string }[],
    range?: [number, number],
  ) => {
    const el = area.current;
    const start = range?.[0] ?? el?.selectionStart ?? value.length;
    const end = range?.[1] ?? el?.selectionEnd ?? value.length;
    let taken = files;
    const added: PromptFile[] = [];
    const tokens: string[] = [];
    for (const { name, resolved, ref } of list) {
      const known = typeof resolved === "string" ? resolved : undefined;
      const label = uniqueLabel(ref ?? known, name, taken);
      const entry: PromptFile = ref ? { label, ref } : known ? { label, path: known } : { label };
      if (!taken.some((f) => f.label === label)) {
        taken = [...taken, entry];
        added.push(entry);
      }
      tokens.push(`@${label}`);
      if (typeof resolved !== "string")
        void resolved.then((path) => {
          onFilesChange((fs) =>
            path ? fs.map((f) => (f.label === label ? { label, path } : f)) : fs,
          );
          // Not saved: take its token back out of the text.
          if (!path) onChange(area.current?.value.split(`@${label} `).join("") ?? "");
        });
    }
    if (tokens.length === 0) return;
    onFilesChange((fs) => [...fs, ...added]);
    const before = value.slice(0, start);
    const lead = before && !/\s$/.test(before) ? " " : "";
    const text = `${lead}${tokens.join(" ")} `;
    onChange(before + text + value.slice(end));
    setCaret(start + text.length);
  };

  const addFiles = (list: File[], folders: boolean[] = []) =>
    insert(
      list.flatMap((file, i) => {
        const folder = folders[i] ?? false;
        const resolved = resolveFile(file, folder);
        if (resolved === null) return [];
        return [{ name: `${file.name || "pasted.png"}${folder ? "/" : ""}`, resolved }];
      }),
    );

  const addPaths = (list: { name: string; path: string }[]) =>
    insert(list.map(({ name, path }) => ({ name, resolved: path })));

  const addMention = (m: Mention, range?: [number, number]) =>
    insert([{ name: mentionLabel(m.label), resolved: "", ref: m.ref }], range);

  const pick = (m: Mention) => {
    if (!mention) return;
    addMention(m, [mention.at, caret]);
    setResults([]);
  };

  useImperativeHandle(ref, () => ({
    addFiles,
    addPaths,
    addMention: (m) => addMention(m),
    startMention: () => {
      const at = area.current?.selectionStart ?? value.length;
      const before = value.slice(0, at);
      const text = before && !/\s$/.test(before) ? " @" : "@";
      onChange(before + text + value.slice(at));
      setDismissed(null);
      setCaretAt(at + text.length);
      setFocused(true);
      setCaret(at + text.length);
    },
    focus: () => area.current?.focus(),
  }));

  const pattern = tokenPattern(files);
  const pending = new Set(files.filter((f) => !f.path && !f.ref).map((f) => `@${f.label}`));
  const parts: React.ReactNode[] = [];
  if (pattern) {
    let last = 0;
    for (const m of value.matchAll(pattern)) {
      parts.push(value.slice(last, m.index));
      parts.push(
        <mark
          key={m.index}
          className={cn(
            "rounded-[3px] bg-[color-mix(in_srgb,var(--iris)_22%,transparent)] text-transparent shadow-[0_0_0_1.5px_color-mix(in_srgb,var(--iris)_22%,transparent)]",
            pending.has(m[0]) && "animate-pulse",
          )}
        >
          {m[0]}
        </mark>,
      );
      last = m.index + m[0].length;
    }
    parts.push(value.slice(last));
  }

  return (
    <div
      className={cn(
        "relative",
        !bare && field,
        dragOver && "outline-2 -outline-offset-2 outline-iris outline-dashed",
        className,
      )}
    >
      {pattern ? (
        <div
          ref={backdrop}
          aria-hidden
          className={cn(
            text,
            "pointer-events-none absolute inset-0 overflow-hidden text-transparent",
          )}
        >
          {parts}
          {/* A trailing newline needs a character after it to take up a line. */}
          {"​"}
        </div>
      ) : null}
      <textarea
        ref={area}
        value={value}
        spellCheck={false}
        className={cn(
          text,
          "relative block bg-transparent text-fg placeholder:text-faint focus:outline-none disabled:opacity-50",
        )}
        onChange={(e) => {
          onChange(e.target.value);
          setCaretAt(e.target.selectionStart);
          // Deleting the `@` Esc closed lets a new one open the picker again.
          if (dismissed !== null && e.target.value[dismissed] !== "@") setDismissed(null);
        }}
        onSelect={(e) => setCaretAt(e.currentTarget.selectionStart)}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          onBlur?.(e);
        }}
        onScroll={(e) => {
          if (backdrop.current) backdrop.current.scrollTop = e.currentTarget.scrollTop;
          onScroll?.(e);
        }}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          setDragOver(false);
          if (e.dataTransfer.files.length === 0) return;
          e.preventDefault();
          e.stopPropagation();
          addFiles(...droppedFiles(e.dataTransfer));
        }}
        onPaste={(e) => {
          const pasted = Array.from(e.clipboardData.files);
          if (pasted.length > 0) {
            e.preventDefault();
            addFiles(pasted);
          }
          onPaste?.(e);
        }}
        onKeyDown={(e) => {
          if (mention) {
            const n = results.length;
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setDismissed(mention.at);
              return;
            }
            if (n > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
              e.preventDefault();
              setActive((a) => (a + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
              return;
            }
            const chosen = results[active];
            if (chosen && (e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
              e.preventDefault();
              pick(chosen);
              return;
            }
          }
          // Backspace right after a token removes all of it.
          const el = e.currentTarget;
          if (
            e.key === "Backspace" &&
            pattern &&
            el.selectionStart === el.selectionEnd &&
            el.selectionStart > 0
          ) {
            const caret = el.selectionStart;
            const before = value.slice(0, caret);
            const hit = files
              .map((f) => `@${f.label}`)
              .sort((a, b) => b.length - a.length)
              .find((t) => before.endsWith(t));
            if (hit) {
              e.preventDefault();
              onChange(value.slice(0, caret - hit.length) + value.slice(caret));
              setCaret(caret - hit.length);
              return;
            }
          }
          onKeyDown?.(e);
        }}
        {...rest}
      />
      {mention && searchMentions ? (
        <MentionMenu
          area={area.current}
          at={mention.at}
          query={mention.query}
          search={searchMentions}
          active={active}
          onActive={setActive}
          onResults={onResults}
          onPick={pick}
        />
      ) : null}
    </div>
  );
});

/** The files of a drop, and which of them are folders. */
export function droppedFiles(data: DataTransfer): [File[], boolean[]] {
  const files = Array.from(data.files);
  const items = Array.from(data.items).filter((i) => i.kind === "file");
  const folders = files.map(
    (_, i) => items.length === files.length && Boolean(items[i]?.webkitGetAsEntry()?.isDirectory),
  );
  return [files, folders];
}
