import { useRef, useState } from "react";
import { toast } from "sonner";
import { diskPath } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { IntakeState } from "@/generated/IntakeState";
import { Button, droppedFiles, Meter, type ResolveFile } from "@/kit";
import { Copy } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { AskBar } from "../directions/Top";
import { ToolsNeeded } from "../game/start/Tools";
import { bytesProgress, uploadSource } from "../game/start/upload";
import { AskBox, type AskBoxHandle, type Sent } from "../shared/AskBox";

const EXAMPLES = [
  "play.google.com/store/apps/details?id=…",
  "Find the top 3 one-tap jumpers and study the best one",
  "Study the shop in this video: youtube.com/watch?v=…",
];

interface Uploading {
  key: string;
  name: string;
  sent: number;
  total: number;
}

/**
 * Bringing games to study: sends what the user gave (a link, files, words) to the study agent and
 * opens the game page. Shared by Bring a game and the box at the bottom of Study.
 */
function useBringGame() {
  const project = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const [busy, setBusy] = useState(false);
  const [uploads, setUploads] = useState<Uploading[]>([]);
  // A game folder attached can be made ours instead of studied.
  const [folders, setFolders] = useState<string[]>([]);
  const start = async ({ words, paths }: Sent, ours = false) => {
    if (!project || (!words && paths.length === 0)) return;
    if (uploads.length > 0) throw new Error("Wait for the files to finish sending");
    setBusy(true);
    try {
      const added = await rpc("intake.add", {
        project,
        ...(words ? { text: words } : {}),
        ...(paths.length ? { paths } : {}),
      });
      setFolders([]);
      if (ours) {
        await rpc("intake.copy", { project });
        navigate("study", ["ours"]);
        return;
      }
      // Every job is a fresh study session: this one studies what was just brought.
      await rpc("intake.study", { project, sources: added.map((s) => s.id) });
      const game = added.find((s) => s.kind !== "idea");
      navigate("study", game ? ["game", game.id, "xray"] : []);
    } finally {
      setBusy(false);
    }
  };

  // On disk (desktop) a file or folder goes in by its path; in a browser a file uploads.
  const resolveFile: ResolveFile = (file, isFolder) => {
    const path = diskPath(file);
    if (path) {
      if (isFolder) setFolders((f) => [...f, path]);
      return path;
    }
    if (isFolder) {
      toast.info(`${file.name}: folders can be dropped in the desktop app. Here, zip it first.`);
      return null;
    }
    if (!project) return null;
    const key = `${file.name}-${file.size}-${Math.random()}`;
    setUploads((u) => [...u, { key, name: file.name, sent: 0, total: file.size }]);
    uploadSource(project, file, (sent, total) =>
      setUploads((u) => u.map((x) => (x.key === key ? { ...x, sent, total } : x))),
    )
      .catch((e: Error) => toast.error(`${file.name}: ${e.message}`))
      .finally(() => setUploads((u) => u.filter((x) => x.key !== key)));
    return null;
  };

  return { start, resolveFile, busy, uploads, folders };
}

/** Upload progress for files sent from a browser. */
function Uploads({ uploads }: { uploads: Uploading[] }) {
  return uploads.map((u) => (
    <div key={u.key} className="grid gap-1 text-xs text-muted">
      <span className="flex">
        <span className="flex-1 truncate">{u.name}</span>
        {bytesProgress(u.sent, u.total)}
      </span>
      <Meter value={u.sent} max={Math.max(u.total, 1)} />
    </div>
  ));
}

/** Study's ask box, at the bottom of the shelf: bring another game. */
export function StudyBar() {
  const { start, resolveFile, uploads } = useBringGame();
  return (
    <>
      {uploads.length > 0 ? (
        <div className="mx-auto grid w-full max-w-[640px] gap-2 px-7">
          <Uploads uploads={uploads} />
        </div>
      ) : null}
      <AskBar
        placeholder="Paste a store link, a web game or a video, or tell the agent what to study…"
        resolveFile={resolveFile}
        onSend={(sent) => start(sent)}
      />
    </>
  );
}

/**
 * Bring a game (`#/study/bring`): Mosim's ask box. A link, anything attached (an app, a folder, a
 * video, screenshots, docs) or just words; it goes to the study agent as it is, and sending opens
 * the game page right away.
 */
export function BringPrompt({ intake }: { intake: IntakeState }) {
  const { start, resolveFile, busy, uploads, folders } = useBringGame();
  const box = useRef<AskBoxHandle>(null);
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <section
        aria-label="Drop zone"
        className="mx-auto grid w-full max-w-[680px] gap-5 px-6 pt-[12vh] pb-10"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files.length > 0)
            box.current?.addFiles(...droppedFiles(e.dataTransfer));
        }}
      >
        <h2 className="text-center font-display text-[26px] leading-8">
          What game should we study?
        </h2>
        <AskBox
          ref={box}
          rows={4}
          className="shadow-none"
          placeholder="Paste a store link, a web game or a video, or just tell the agent what to look for…"
          resolveFile={resolveFile}
          onSend={(sent) => start(sent)}
        />
        {folders.length > 0 ? (
          <Button
            size="sm"
            variant="ghost"
            icon={Copy}
            loading={busy}
            className="justify-self-end"
            title="Copy this game in as yours instead of studying it"
            onClick={() => {
              const sent = box.current?.take();
              if (sent) start(sent, true).catch((e: Error) => toast.error(e.message));
            }}
          >
            Make it ours
          </Button>
        ) : null}
        <Uploads uploads={uploads} />
        <div className="grid justify-items-center gap-1">
          {EXAMPLES.map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => box.current?.put(e.replace(/…$/, ""))}
              className="rounded-full px-3 py-1 text-xs text-faint hover:bg-surface-2 hover:text-fg"
            >
              {e}
            </button>
          ))}
        </div>
        <ToolsNeeded intake={intake} />
      </section>
    </div>
  );
}
