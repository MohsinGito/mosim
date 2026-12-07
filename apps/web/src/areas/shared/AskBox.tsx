import { forwardRef, useImperativeHandle, useRef, useState } from "react";
import { toast } from "sonner";
import { itemRef, MOSIM_FILE, MOSIM_LABEL, MOSIM_REF, useResolveFile } from "@/data/attach";
import { useProject } from "@/data/project";
import {
  droppedFiles,
  IconButton,
  type PromptFile,
  PromptInput,
  type PromptInputHandle,
  promptReady,
  promptText,
  type ResolveFile,
  Spinner,
} from "@/kit";
import { ArrowUp, Crosshair, PaperclipIcon } from "@/kit/icons";
import { cn } from "@/lib/utils";

/** What the user sent: the message as the agent reads it, their bare words, and attached files. */
export interface Sent {
  /** The words with attached files as paths and each picked item named (`@Hero is \`actor:hero\``). */
  message: string;
  /** Just what they typed. */
  words: string;
  /** Files attached or dropped in, as paths. */
  paths: string[];
}

export interface AskBoxHandle {
  /** Takes what's in the box (and empties it), for a second way to send it ("Make it ours"). */
  take(): Sent | null;
  /** Puts words in the box (an example picked), to send or change. */
  put(words: string): void;
  /** Adds files dropped somewhere around the box. */
  addFiles(files: File[], folders?: boolean[]): void;
  focus(): void;
}

/**
 * Mosim's one box for talking to an agent, the same everywhere (boards, a playable, Bring
 * anything, Study): words, files attached or dropped in, and items from anywhere in Mosim. Where it
 * sits shows the user what they can ask there; `onSend` sends it where that place's work goes.
 * Ask Mosim (the dock) is the other way in, and knows where the user is on its own.
 */
export const AskBox = forwardRef<
  AskBoxHandle,
  {
    placeholder: string;
    onSend: (sent: Sent) => Promise<unknown> | undefined;
    /** What the ask is about (what's picked), shown before the words. */
    chip?: string | undefined;
    /** How a file from the computer gets a path (Study uploads its own way). */
    resolveFile?: ResolveFile;
    rows?: number;
    className?: string;
  }
>(function AskBox({ placeholder, onSend, chip, resolveFile, rows = 1, className }, ref) {
  const root = useProject()?.root;
  const resolveAttachment = useResolveFile();
  const input = useRef<PromptInputHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [files, setFiles] = useState<PromptFile[]>([]);
  const [busy, setBusy] = useState(false);

  const read = (): Sent | null => {
    if (!promptReady(value, files)) return null;
    const { text, refs, words, paths } = promptText(value, files);
    // Picked items name what they are, so the agent can look them up.
    const named = refs.map((r) => {
      const [label, item] = r.split("\t");
      return `@${label} is \`${item}\``;
    });
    return { message: [text, ...named].join("\n").trim(), words: words.trim(), paths };
  };
  const clear = () => {
    setValue("");
    setFiles([]);
  };
  useImperativeHandle(ref, () => ({
    take: () => {
      const sent = read();
      if (sent) clear();
      return sent;
    },
    put: (words) => {
      setValue(words);
      input.current?.focus();
    },
    addFiles: (list, folders) => input.current?.addFiles(list, folders),
    focus: () => input.current?.focus(),
  }));

  const send = () => {
    const sent = read();
    if (busy || !sent) return;
    setBusy(true);
    Promise.resolve(onSend(sent))
      .then(clear)
      .catch((e: Error) => toast.error(e.message))
      .finally(() => setBusy(false));
  };

  /**
   * Something dropped on the bar around the text: files from the computer, or a card or a game
   * file dragged from elsewhere in Mosim. All go in at the caret (the text takes files itself).
   */
  const drop = (e: React.DragEvent) => {
    if (e.dataTransfer.files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      input.current?.addFiles(...droppedFiles(e.dataTransfer));
      return;
    }
    const dragged = e.dataTransfer.getData(MOSIM_REF);
    const rel = dragged.startsWith("file:") ? dragged.slice(5) : e.dataTransfer.getData(MOSIM_FILE);
    const item = itemRef(dragged);
    if (!rel && !item) return;
    e.preventDefault();
    e.stopPropagation();
    if (item) {
      const label = e.dataTransfer.getData(MOSIM_LABEL) || item;
      input.current?.addMention({ ref: item, label, kind: "" });
    } else {
      const path = rel.startsWith("/") || !root ? rel : `${root.replace(/[/\\]+$/, "")}/${rel}`;
      input.current?.addPaths([{ name: path.split("/").at(-1) ?? path, path }]);
    }
    input.current?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop target around the field.
    <div
      data-ui
      className={cn(
        "pointer-events-auto flex w-full items-center gap-1 rounded-[var(--radius-sheet)] border border-line-2 bg-surface p-1 shadow-float",
        className,
      )}
      onDragOver={(e) => {
        const t = e.dataTransfer.types;
        if (t.includes("Files") || t.includes(MOSIM_REF) || t.includes(MOSIM_FILE)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
      onDrop={drop}
    >
      <IconButton
        icon={PaperclipIcon}
        label="Attach a file"
        tooltipSide="top"
        className="mb-1 ml-1 size-8 shrink-0 self-end"
        onClick={() => picker.current?.click()}
      />
      {chip ? (
        <span className="inline-flex h-5 max-w-40 shrink-0 items-center gap-1 rounded-[var(--radius-small)] bg-surface-3 px-1.5 text-xs text-fg">
          <Crosshair aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{chip}</span>
        </span>
      ) : null}
      <PromptInput
        ref={input}
        aria-label="Message to the agent"
        className="min-w-0 flex-1"
        rows={rows}
        maxRows={Math.max(rows, 6)}
        bare
        value={value}
        onChange={setValue}
        files={files}
        onFilesChange={setFiles}
        resolveFile={resolveFile ?? resolveAttachment}
        placeholder={placeholder}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            send();
          }
        }}
      />
      {busy ? (
        <Spinner className="m-3 shrink-0 self-end" />
      ) : (
        <IconButton
          icon={ArrowUp}
          label="Send to the agent"
          shortcut="↵"
          tooltipSide="top"
          className="mr-1 mb-1 size-8 shrink-0 self-end bg-iris text-white hover:bg-iris hover:text-white"
          onClick={send}
        />
      )}
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const list = [...(e.currentTarget.files ?? [])];
          e.currentTarget.value = "";
          if (list.length > 0) input.current?.addFiles(list);
        }}
      />
    </div>
  );
});
