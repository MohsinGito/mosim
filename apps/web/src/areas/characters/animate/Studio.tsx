import type { MoveFile } from "@mosim/runtime/rig";
import { memo, type ReactNode, useMemo, useState } from "react";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useDock } from "@/dock/store";
import type { MoveEntry } from "@/generated/MoveEntry";
import { IconButton, PanelHead, Resizable, SearchInput, TreeRow } from "@/kit";
import {
  ChevronRight,
  type IconType,
  PlayIcon,
  Plus,
  RefreshIcon,
  SparklesIcon,
  Trash2,
  ZapIcon,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { DeleteDialog } from "../DeleteDialog";
import { dropDraft } from "../drafts";
import type { BodyKit } from "../rig/useBody";
import { KIND_WORDS, partName, title } from "./words";

/** The moves' groups in the list, by kind, with the icon each row carries. */
const KIND_GROUPS: { kind: MoveFile["kind"] | null; label: string; icon: IconType }[] = [
  { kind: "loop", label: "Loops", icon: RefreshIcon },
  { kind: "action", label: "Actions", icon: PlayIcon },
  { kind: "reaction", label: "Reactions", icon: ZapIcon },
  { kind: null, label: "Other", icon: PlayIcon },
];

/**
 * The left column of Animate: this character's moves by kind and its
 * joints. Picking a joint selects it in the timeline and the inspector.
 */
export function CharacterPanel({
  kit,
  moves,
  move,
  onMove,
  onNewMove,
  joint,
  onJoint,
  keyed,
}: {
  kit: BodyKit;
  moves: MoveEntry[];
  /** The open move, if any. */
  move: string | null;
  onMove: (name: string) => void;
  onNewMove: () => void;
  joint?: string | null;
  onJoint?: (name: string | null) => void;
  /** Joints the open move keys (a dot beside them). */
  keyed?: Set<string>;
}) {
  const [find, setFind] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const project = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const q = find.trim().toLowerCase();
  const select = useApp((s) => s.select);
  const toggleDock = useApp((s) => s.toggleDock);
  const setDraft = useDock((s) => s.setDraft);
  const body = kit.body;
  // Big characters have hundreds of joints: labels are worked out once, and rows are built only
  // when their group is open and something they show changed.
  const joints = useMemo(() => {
    const list = body?.joints ?? [];
    const depth = new Map<string, number>();
    for (const j of list) depth.set(j.name, j.parent ? (depth.get(j.parent) ?? 0) + 1 : 0);
    return list.map((j) => ({
      name: j.name,
      label: partName(j.name),
      depth: depth.get(j.name) ?? 0,
    }));
  }, [body?.joints]);
  const shownJoints = useMemo(
    () =>
      joints.filter(
        (j) => !q || j.name.toLowerCase().includes(q) || j.label.toLowerCase().includes(q),
      ),
    [joints, q],
  );
  const shownMoves = moves.filter(
    (m) => !q || m.name.toLowerCase().includes(q) || title(m.name).toLowerCase().includes(q),
  );
  const kindOf = (m: MoveEntry) => (m.error ? null : (m.data as unknown as MoveFile | null)?.kind);
  const describe = () => {
    select({
      ref: `character:${kit.id}`,
      label: kit.id,
      detail: "new move",
      context: "the character's moves",
      section: "animation",
    });
    setDraft(`Make a new move for ${kit.id}: `);
    toggleDock(true);
    requestAnimationFrame(() => document.getElementById("dock-input")?.focus());
  };

  return (
    <Resizable
      as="aside"
      id="animate.left"
      edge="right"
      size={232}
      min={180}
      max={480}
      className="flex flex-col border-r border-line bg-bg"
    >
      <PanelHead
        title="Moves"
        actions={<IconButton size="sm" icon={Plus} label="New move" onClick={onNewMove} />}
      >
        <span className="font-mono text-2xs text-faint">{moves.length}</span>
      </PanelHead>
      <div className="shrink-0 px-1.5 pt-1.5">
        <SearchInput value={find} onChange={setFind} placeholder="Find a move or joint…" />
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
        {KIND_GROUPS.map((g) => {
          const list = shownMoves.filter((m) =>
            g.kind ? kindOf(m) === g.kind : !KIND_WORDS.some((k) => k.value === kindOf(m)),
          );
          if (!list.length) return null;
          return (
            <div key={g.label} className="grid gap-px">
              <GroupLabel>{g.label}</GroupLabel>
              {list.map((m) => (
                <MoveRow
                  key={m.name}
                  id={kit.id}
                  entry={m}
                  icon={g.icon}
                  selected={m.name === move}
                  onClick={() => onMove(m.name)}
                  onDelete={() => setDeleting(m.name)}
                />
              ))}
            </div>
          );
        })}
        <button
          type="button"
          onClick={describe}
          className="mt-2 flex h-[var(--row-h)] w-full items-center gap-1.5 rounded-[var(--radius-small)] pl-[22px] text-sm text-iris hover:bg-surface"
        >
          <SparklesIcon aria-hidden className="size-3.5" />
          Describe a new move…
        </button>
        <Group label="Joints" count={joints.length} force={!!q}>
          {() => (
            <JointList
              joints={shownJoints}
              selected={joint ?? null}
              keyed={keyed}
              onJoint={onJoint}
            />
          )}
        </Group>
      </div>
      {deleting ? (
        <DeleteDialog
          id={kit.id}
          move={deleting}
          open
          onClose={() => setDeleting(null)}
          onDelete={async () => {
            if (!project) return;
            await rpc("anim.move.delete", { project, id: kit.id, name: deleting });
            dropDraft(`${project}/${kit.id}/move/${deleting}`);
            if (deleting === move) navigate("characters", [kit.id, "moves"]);
          }}
        />
      ) : null}
    </Resizable>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-2 pt-2.5 pb-1 text-2xs font-semibold tracking-wider text-faint uppercase">
      {children}
    </div>
  );
}

/** The joint rows, re-rendered only when the list, the picked joint or the keyed set change. */
const JointList = memo(function JointList({
  joints,
  selected,
  keyed,
  onJoint,
}: {
  joints: { name: string; label: string; depth: number }[];
  selected: string | null;
  keyed: Set<string> | undefined;
  onJoint: ((name: string | null) => void) | undefined;
}) {
  return (
    <>
      {joints.map((j) => (
        <TreeRow
          key={j.name}
          depth={Math.min(j.depth, 6) * 0.625}
          selected={selected === j.name}
          title={j.name}
          onClick={() => onJoint?.(selected === j.name ? null : j.name)}
          name={
            <span className="flex items-center gap-2">
              <span
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  keyed?.has(j.name) ? "bg-accent" : "border border-faint",
                )}
              />
              {j.label}
            </span>
          }
          badge={
            <span className="ml-auto truncate pl-2 font-mono text-2xs text-faint">{j.name}</span>
          }
        />
      ))}
    </>
  );
});

/** A folding group under the moves (the joints): built only while open. */
function Group({
  label,
  count,
  force,
  children,
}: {
  label: string;
  count: number;
  /** Shown open regardless (while searching). */
  force?: boolean;
  children: () => ReactNode;
}) {
  const [opened, setOpen] = useState(false);
  const open = opened || Boolean(force);
  return (
    <div className="mt-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-1 px-1 pt-2.5 pb-1 text-left text-2xs font-semibold tracking-wider text-faint uppercase hover:text-fg"
      >
        <ChevronRight
          className={cn(
            "size-3 shrink-0 transition-transform duration-[var(--dur-fast)]",
            open && "rotate-90",
          )}
        />
        {label}
        <span className="ml-auto font-mono font-normal tracking-normal">{count}</span>
      </button>
      {open ? <div className="grid gap-px pb-1">{children()}</div> : null}
    </div>
  );
}

/** A move: its kind's icon, name and length, and a delete button on hover; drag it into Ask Agent. */
function MoveRow({
  id,
  entry,
  icon,
  selected,
  onClick,
  onDelete,
}: {
  id: string;
  entry: MoveEntry;
  icon: IconType;
  selected: boolean;
  onClick: () => void;
  onDelete: () => void;
}) {
  const data = entry.error ? null : (entry.data as unknown as MoveFile | null);
  const seconds = data ? data.length / (data.fps ?? 30) : null;
  return (
    <TreeRow
      icon={icon}
      selected={selected}
      onClick={onClick}
      aria-current={selected ? "page" : undefined}
      {...dragRef(`move:${id}/${entry.name}`, title(entry.name))}
      name={title(entry.name)}
      badge={
        entry.error ? (
          <span title={entry.error} className="ml-auto size-1.5 shrink-0 rounded-full bg-bad" />
        ) : seconds !== null ? (
          <span className="ml-auto font-mono text-2xs text-faint tabular-nums">
            {seconds.toFixed(1)}s
          </span>
        ) : null
      }
      actions={
        <IconButton
          size="sm"
          icon={Trash2}
          label="Delete move"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        />
      }
    />
  );
}
