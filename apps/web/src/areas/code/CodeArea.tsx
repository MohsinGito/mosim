import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import {
  Button,
  confirmDelete,
  EmptyState,
  IconButton,
  PanelHead,
  Resizable,
  SearchInput,
  Skeleton,
  TreeRow,
} from "@/kit";
import { FileCode, Folder, FolderOpen, X } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { alsoText, previewKind } from "./kinds";
import { defineTheme, disposeModel, modelFor, monaco, THEME } from "./monaco";
import { Preview } from "./Preview";
import { parentFolders } from "./tree";

/**
 * Open tabs and unsaved files, outside the area so they survive leaving it (the area unmounts;
 * Monaco keeps the models and their undo).
 */
const useCode = create<{
  project: string | null;
  tabs: string[];
  /** Folders open in the file list. */
  expanded: Record<string, boolean>;
  /** Files with edits not saved yet. */
  dirty: Record<string, boolean>;
  /** Open files that changed on disk while they had unsaved edits. */
  stale: Record<string, boolean>;
}>(() => ({ project: null, tabs: [], expanded: {}, dirty: {}, stale: {} }));

/** Code: the game's files in Monaco (the editor inside VS Code and Cursor). */
export default function CodeArea() {
  const project = useProjectId();
  const active = useApp((s) => (s.route.area === "code" ? s.route.params.file : undefined));
  const setParams = useApp((s) => s.setParams);
  const setWhere = useApp((s) => s.setWhere);
  const tabs = useCode((s) => s.tabs);

  // Another project: its own tabs.
  useEffect(() => {
    const state = useCode.getState();
    if (state.project === project) return;
    if (state.project) for (const t of state.tabs) disposeModel(state.project, t);
    useCode.setState({ project, tabs: [], expanded: {}, dirty: {}, stale: {} });
  }, [project]);

  // Opening a file (from the list or a link) adds its tab and shows its folder.
  useEffect(() => {
    if (!active) return;
    useCode.setState((s) => ({
      tabs: s.tabs.includes(active) ? s.tabs : [...s.tabs, active],
      expanded: {
        ...s.expanded,
        ...Object.fromEntries(parentFolders(active).map((f) => [f, true])),
      },
    }));
  }, [active]);

  // The dock's agent hears which file is open.
  useEffect(() => {
    if (!active) return;
    setWhere({ label: active, note: `The user has ${active} open in the Code area.` });
    return () => setWhere(null);
  }, [active, setWhere]);

  const open = (path: string | undefined) => setParams({ file: path });
  const close = async (path: string) => {
    const { dirty } = useCode.getState();
    if (
      dirty[path] &&
      !(await confirmDelete({
        title: `Close ${path.split("/").pop()}?`,
        description: "Your changes to it aren't saved.",
        action: "Close without saving",
      }))
    )
      return;
    const i = tabs.indexOf(path);
    const rest = tabs.filter((t) => t !== path);
    useCode.setState((s) => ({
      tabs: rest,
      dirty: { ...s.dirty, [path]: false },
      stale: { ...s.stale, [path]: false },
    }));
    if (project) disposeModel(project, path);
    if (path === active) open(rest[Math.min(i, rest.length - 1)]);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <Resizable
        id="code.files"
        edge="right"
        size={260}
        min={180}
        max={480}
        className="flex flex-col border-r border-line bg-bg-2"
      >
        <FileList active={active} onOpen={open} />
      </Resizable>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {tabs.length > 0 ? (
          <TabStrip tabs={tabs} active={active} onOpen={open} onClose={(p) => void close(p)} />
        ) : null}
        {project && active ? (
          <FileView key={`${project}:${active}`} project={project} path={active} />
        ) : (
          <EmptyState art="compass" title="Pick a file">
            Your game's code shows here, just like in VS Code or Cursor.
          </EmptyState>
        )}
      </div>
    </div>
  );
}

function FileList({
  active,
  onOpen,
}: {
  active: string | undefined;
  onOpen: (path: string) => void;
}) {
  const project = useProjectId();
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  // Finding a file searches what git keeps; the list itself shows everything.
  const files = useRpc("code.files", project && q ? { project } : null);
  const matches = useMemo(
    () => (q ? (files.data?.files ?? []).filter((f) => f.toLowerCase().includes(q)) : null),
    [q, files.data],
  );

  return (
    <>
      <PanelHead title="Files" />
      <div className="p-2">
        <SearchInput value={filter} onChange={setFilter} placeholder="Find a file" />
      </div>
      <div role="tree" className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {!project ? null : matches ? (
          matches.length ? (
            matches.map((path) => (
              <TreeRow
                key={path}
                {...dragRef(`file:${path}`)}
                icon={FileCode}
                name={path}
                selected={path === active}
                onClick={() => onOpen(path)}
                title={path}
              />
            ))
          ) : files.isLoading ? (
            <Skeleton lines={4} className="p-2" />
          ) : (
            <p className="p-2 text-sm text-faint">No file matches.</p>
          )
        ) : (
          <FolderRows project={project} dir="" depth={0} active={active} onOpen={onOpen} />
        )}
      </div>
    </>
  );
}

/** One folder's files and folders, loaded when it opens (so `node_modules/` costs nothing shut). */
function FolderRows({
  project,
  dir,
  depth,
  active,
  onOpen,
}: {
  project: string;
  dir: string;
  depth: number;
  active: string | undefined;
  onOpen: (path: string) => void;
}) {
  const entries = useRpc("code.dir", { project, dir });
  const expanded = useCode((s) => s.expanded);
  const dirty = useCode((s) => s.dirty);
  const toggle = (path: string) =>
    useCode.setState((s) => ({ expanded: { ...s.expanded, [path]: !s.expanded[path] } }));

  if (entries.isLoading) return <Skeleton lines={depth ? 2 : 6} className="p-2" />;
  if (entries.error) return <p className="p-2 text-sm text-bad">{entries.error.message}</p>;
  if (!entries.data?.length && depth === 0) {
    return <p className="p-2 text-sm text-faint">This folder is empty.</p>;
  }
  return (
    <>
      {entries.data?.map((e) => {
        if (!e.isDir) {
          return (
            <TreeRow
              key={e.path}
              {...dragRef(`file:${e.path}`)}
              icon={FileCode}
              name={e.name}
              depth={depth}
              muted={e.ignored}
              selected={e.path === active}
              badge={dirty[e.path] ? <DirtyDot /> : undefined}
              onClick={() => onOpen(e.path)}
              title={e.path}
            />
          );
        }
        const isOpen = Boolean(expanded[e.path]);
        return (
          <Fragment key={e.path}>
            <TreeRow
              {...dragRef(`file:${e.path}`)}
              icon={isOpen ? FolderOpen : Folder}
              name={e.name}
              depth={depth}
              muted={e.ignored}
              open={isOpen}
              onToggle={() => toggle(e.path)}
              onClick={() => toggle(e.path)}
              title={e.path}
            />
            {isOpen ? (
              <FolderRows
                project={project}
                dir={e.path}
                depth={depth + 1}
                active={active}
                onOpen={onOpen}
              />
            ) : null}
          </Fragment>
        );
      })}
    </>
  );
}

function DirtyDot() {
  return <span role="img" aria-label="Not saved" className="block size-2 rounded-full bg-fg/70" />;
}

function TabStrip({
  tabs,
  active,
  onOpen,
  onClose,
}: {
  tabs: string[];
  active: string | undefined;
  onOpen: (path: string) => void;
  onClose: (path: string) => void;
}) {
  const dirty = useCode((s) => s.dirty);
  return (
    <div role="tablist" className="flex h-9 shrink-0 overflow-x-auto border-b border-line bg-bg-2">
      {tabs.map((path) => {
        const selected = path === active;
        return (
          <div
            key={path}
            role="tab"
            tabIndex={0}
            aria-selected={selected}
            title={path}
            onClick={() => onOpen(path)}
            onKeyDown={(e) => {
              if (e.key === "Enter") onOpen(path);
            }}
            onAuxClick={(e) => {
              if (e.button === 1) onClose(path);
            }}
            className={cn(
              "group/tab flex shrink-0 cursor-default items-center gap-1.5 border-r border-line pr-1 pl-3 text-sm text-muted hover:text-fg",
              selected && "bg-bg text-fg",
            )}
          >
            <FileCode className="size-3.5 text-faint" aria-hidden />
            <span className="max-w-48 truncate">{path.split("/").pop()}</span>
            <span className="grid size-5 place-items-center">
              {dirty[path] ? (
                <span className="group-hover/tab:hidden">
                  <DirtyDot />
                </span>
              ) : null}
              <IconButton
                size="sm"
                icon={X}
                label="Close"
                className={cn(
                  "size-5",
                  dirty[path] && "hidden group-hover/tab:inline-flex",
                  !dirty[path] && !selected && "opacity-0 group-hover/tab:opacity-100",
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  onClose(path);
                }}
              />
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** An open file: a viewer for pictures, video, sound, models and fonts; the editor for text. */
function FileView({ project, path }: { project: string; path: string }) {
  const kind = previewKind(path);
  const [asText, setAsText] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  if (!kind || asText) {
    return (
      <Editor
        project={project}
        path={path}
        extra={
          kind ? (
            <Button size="sm" variant="ghost" onClick={() => setAsText(false)}>
              Preview
            </Button>
          ) : null
        }
      />
    );
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PathBar path={path}>
        {info ? <span className="tabular-nums">{info}</span> : null}
        {alsoText(path) ? (
          <Button size="sm" variant="ghost" onClick={() => setAsText(true)}>
            Edit code
          </Button>
        ) : null}
      </PathBar>
      <Preview project={project} path={path} kind={kind} onInfo={setInfo} />
    </div>
  );
}

/** The open file's folders, and what can be done with it on the right. */
function PathBar({ path, children }: { path: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-xs text-faint">
      <span className="min-w-0 flex-1 truncate font-mono">{path.split("/").join(" › ")}</span>
      {children}
    </div>
  );
}

/** One open file in Monaco. ⌘S / Ctrl+S saves. Follows changes on disk while it has no edits. */
function Editor({
  project,
  path,
  extra,
}: {
  project: string;
  path: string;
  /** More in the path bar (back to the preview of an SVG). */
  extra?: React.ReactNode;
}) {
  const client = useQueryClient();
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  /** The version Monaco had when the file was last loaded or saved. */
  const saved = useRef<number | null>(null);
  const [saving, setSaving] = useState(false);
  const file = useRpc("file.read", { project, path });
  const stale = useCode((s) => Boolean(s.stale[path]));
  const dirty = useCode((s) => Boolean(s.dirty[path]));
  const text = file.data?.text;
  const loaded = text !== undefined;

  const markDirty = (value: boolean) =>
    useCode.setState((s) =>
      s.dirty[path] === value ? s : { dirty: { ...s.dirty, [path]: value } },
    );
  const markStale = (value: boolean) =>
    useCode.setState((s) =>
      s.stale[path] === value ? s : { stale: { ...s.stale, [path]: value } },
    );

  const save = async () => {
    const model = editor.current?.getModel();
    if (!model) return;
    const version = model.getAlternativeVersionId();
    setSaving(true);
    try {
      const done = await rpc("code.save", { project, path, text: model.getValue() });
      saved.current = version;
      markDirty(model.getAlternativeVersionId() !== version);
      markStale(false);
      client.setQueryData(["file.read", { project, path }], done);
      void client.invalidateQueries({ queryKey: ["code.files"] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  // The editor, once the file is loaded. The model outlives it while the tab is open.
  // biome-ignore lint/correctness/useExhaustiveDependencies: made once per file; text updates below
  useEffect(() => {
    if (!host.current || text === undefined) return;
    defineTheme();
    const model = modelFor(project, path, text);
    const ed = monaco.editor.create(host.current, {
      model,
      theme: THEME,
      automaticLayout: true,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono"),
      fontSize: 13,
      fontLigatures: true,
      minimap: { enabled: true },
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      renderLineHighlight: "all",
      padding: { top: 8 },
    });
    editor.current = ed;
    if (!useCode.getState().dirty[path]) saved.current = model.getAlternativeVersionId();
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void saveRef.current());
    const sub = model.onDidChangeContent(() =>
      markDirty(model.getAlternativeVersionId() !== saved.current),
    );
    ed.focus();
    // Follow the app's dark / light theme.
    const themeWatch = new MutationObserver(defineTheme);
    themeWatch.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => {
      themeWatch.disconnect();
      sub.dispose();
      ed.dispose();
      editor.current = null;
    };
  }, [loaded, project, path]);

  // The file changed on disk (an agent, another editor): take it if nothing is unsaved here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new text from disk
  useEffect(() => {
    const model = editor.current?.getModel();
    if (!model || text === undefined || model.getValue() === text) {
      markStale(false);
      return;
    }
    if (useCode.getState().dirty[path]) {
      markStale(true);
      return;
    }
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
    saved.current = model.getAlternativeVersionId();
    markDirty(false);
  }, [text]);

  const reload = () => {
    const model = editor.current?.getModel();
    if (!model || text === undefined) return;
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
    saved.current = model.getAlternativeVersionId();
    markDirty(false);
    markStale(false);
  };

  if (file.error) {
    return (
      <EmptyState art="compass" title="Mosim can't show this kind of file">
        {file.error.message}
      </EmptyState>
    );
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PathBar path={path}>
        {extra}
        {stale ? (
          <>
            <span className="text-warn">Changed outside while you were editing</span>
            <Button size="sm" variant="ghost" onClick={reload}>
              Load theirs
            </Button>
          </>
        ) : null}
        <Button
          size="sm"
          variant={dirty ? "primary" : "ghost"}
          disabled={!dirty}
          loading={saving}
          onClick={() => void save()}
        >
          {dirty ? "Save" : "Saved"}
        </Button>
      </PathBar>
      {loaded ? (
        <div ref={host} className="min-h-0 min-w-0 flex-1" />
      ) : (
        <Skeleton lines={8} className="p-6" />
      )}
    </div>
  );
}
