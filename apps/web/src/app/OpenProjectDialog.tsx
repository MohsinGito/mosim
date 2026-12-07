import { useEffect, useState } from "react";
import { rpc } from "@/data/core";
import { useRpc } from "@/data/queries";
import { Badge, Button, Dialog, Input, Row, Skeleton } from "@/kit";
import { ArrowUp, Folder, FolderOpen, Home, Plus, Sparkles } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { useInitProject, useOpenProject } from "./projectActions";

/**
 * Opens a game folder. In the desktop app the native picker is one click away; the browser
 * build browses folders through the core.
 */
export function OpenProjectDialog() {
  const open = useApp((s) => s.openProjectDialog);
  const setOpen = useApp((s) => s.setOpenProjectDialog);
  const [path, setPath] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const listing = useRpc("fs.list", open ? { path } : null);
  const openProject = useOpenProject();
  const initProject = useInitProject();
  const [busy, setBusy] = useState(false);
  // The name being typed for a new folder; null while not making one.
  const [newName, setNewName] = useState<string | null>(null);
  const [newError, setNewError] = useState<string | null>(null);

  useEffect(() => {
    if (listing.data) setTyped(listing.data.path);
  }, [listing.data]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const pickNative = async () => {
    const picked = await window.mosim?.pickFolder();
    if (picked) setPath(picked);
  };

  const current = listing.data;
  const makeFolder = async () => {
    if (!current || !newName?.trim()) return;
    try {
      const made = await rpc("fs.mkdir", { parent: current.path, name: newName });
      setNewName(null);
      setPath(made.path);
    } catch (e) {
      setNewError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="Open a game"
      description="Pick a game folder. Mosim keeps everything it adds in one .mosim/ folder and never touches the rest."
      className="w-[min(640px,94vw)]"
      footer={
        current?.isProject ? (
          <Button
            variant="primary"
            icon={FolderOpen}
            loading={busy}
            onClick={() => run(() => openProject(current.path))}
          >
            Open {current.path.split(/[\\/]/).pop()}
          </Button>
        ) : (
          <>
            <span className="mr-auto text-xs text-faint">
              This folder isn't a Mosim project yet.
            </span>
            <Button
              variant="primary"
              icon={Sparkles}
              loading={busy}
              disabled={!current}
              onClick={() => current && run(() => initProject(current.path))}
            >
              Set up Mosim here
            </Button>
          </>
        )
      }
    >
      <div className="flex items-center gap-1.5 border-b border-line p-3">
        <Button
          size="sm"
          variant="ghost"
          icon={Home}
          onClick={() => setPath(null)}
          aria-label="Home"
        />
        <Button
          size="sm"
          variant="ghost"
          icon={ArrowUp}
          disabled={!current?.parent}
          onClick={() => current?.parent && setPath(current.parent)}
          aria-label="Up one folder"
        />
        <form
          className="flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            setPath(typed);
          }}
        >
          <Input
            mono
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            aria-label="Folder path"
          />
        </form>
        <Button
          size="sm"
          icon={Plus}
          disabled={!current}
          onClick={() => {
            setNewName("");
            setNewError(null);
          }}
        >
          New folder
        </Button>
        {window.mosim ? (
          <Button size="sm" icon={FolderOpen} onClick={pickNative}>
            Browse…
          </Button>
        ) : null}
      </div>
      <div className="h-[340px] overflow-auto p-2">
        {newName !== null ? (
          <form
            className="grid gap-1 px-2 pb-2"
            onSubmit={(e) => {
              e.preventDefault();
              void makeFolder();
            }}
          >
            <div className="flex items-center gap-2">
              <Folder className="size-4 shrink-0 text-faint" />
              <Input
                autoFocus
                value={newName}
                placeholder="Folder name"
                aria-label="New folder name"
                onChange={(e) => {
                  setNewName(e.target.value);
                  setNewError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setNewName(null);
                  }
                }}
              />
              <Button size="sm" variant="primary" type="submit" disabled={!newName.trim()}>
                Create
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setNewName(null)}>
                Cancel
              </Button>
            </div>
            {newError ? <p className="pl-6 text-xs text-bad">{newError}</p> : null}
          </form>
        ) : null}
        {listing.isLoading ? <Skeleton lines={6} /> : null}
        {listing.error ? <p className="p-3 text-sm text-bad">{listing.error.message}</p> : null}
        {current?.entries.length === 0 ? (
          <p className="p-3 text-sm text-faint">No folders here.</p>
        ) : null}
        {current?.entries.map((entry) => (
          <Row key={entry.path} onClick={() => setPath(entry.path)}>
            <Folder className={entry.isProject ? "size-4 text-accent" : "size-4 text-faint"} />
            <span className="truncate text-fg">{entry.name}</span>
            {entry.isProject ? (
              <Badge tone="accent" className="ml-auto">
                Mosim project
              </Badge>
            ) : null}
          </Row>
        ))}
      </div>
    </Dialog>
  );
}
