import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import { Badge, Skeleton } from "@/kit";

/** Every place that uses a ref, with file:line, from the index (0 tokens). */
export function Usages({
  refName,
  empty = "Nothing uses it yet.",
}: {
  refName: string;
  empty?: string;
}) {
  const projectId = useProjectId();
  const uses = useRpc("index.uses", projectId ? { project: projectId, ref: refName } : null);
  if (uses.isLoading) return <Skeleton lines={2} className="p-0" />;
  const list = uses.data ?? [];
  if (list.length === 0) return <p className="text-sm text-faint">{empty}</p>;
  return (
    <ul className="grid gap-1">
      {list.map((u, i) => (
        <li
          // biome-ignore lint/suspicious/noArrayIndexKey: one ref may be used twice on a line
          key={`${u.path}:${u.line}:${u.fromRef}:${i}`}
          className="grid gap-0.5 rounded-[var(--radius-control)] px-1.5 py-1 hover:bg-surface-2"
        >
          <div className="flex items-center gap-2">
            <Badge tone={u.source === "code" ? "info" : "neutral"}>{u.source}</Badge>
            <span className="truncate font-mono text-xs text-fg" title={u.path}>
              {u.path}
              {u.line ? `:${u.line}` : ""}
            </span>
          </div>
          {u.snippet || u.fromRef ? (
            <span className="truncate pl-1 font-mono text-2xs text-faint">
              {u.snippet ?? u.fromRef}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
