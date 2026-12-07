import { type Ref, useEffect, useRef, useState } from "react";
import { useScenariosState } from "@/areas/play/ScenarioTiles";
import {
  useCharacters,
  useDocs,
  usePlayables,
  useProjectId,
  useSkins,
  useStudioEdits,
} from "@/data/project";
import { cn } from "@/lib/utils";
import type { AreaId } from "@/stores/app";
import { useNewsStore } from "./store";

export { useNewsStore };

/**
 * What's new: things that showed up since the user last looked (an agent made a character, a
 * scenario, a video…). The tab that holds one gets a dot on the rail; the thing itself gets a dot
 * until it has been on screen. Nothing is new the first time a game is opened.
 */
export type NewsKind = "scenario" | "character" | "edit" | "playable" | "skin" | "doc";

interface Source {
  kind: NewsKind;
  area: AreaId;
  useIds: () => string[] | undefined;
}

/** Everything that can be new, and the tab it lives in. Add a line to watch something more. */
const SOURCES: Source[] = [
  {
    kind: "scenario",
    area: "play",
    useIds: () => useScenariosState()?.scenarios.map((s) => s.id),
  },
  { kind: "character", area: "characters", useIds: () => useCharacters()?.map((c) => c.id) },
  { kind: "edit", area: "studio", useIds: () => useStudioEdits()?.map((e) => e.id) },
  { kind: "playable", area: "studio", useIds: () => usePlayables()?.map((p) => p.id) },
  { kind: "skin", area: "reskin", useIds: () => useSkins()?.map((s) => s.id) },
  { kind: "doc", area: "design", useIds: () => useDocs()?.map((d) => d.id) },
];

function Watch({ source }: { source: Source }) {
  const ids = source.useIds();
  const project = useNewsStore((s) => s.project);
  const key = ids?.join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the joined ids are the trigger
  useEffect(() => {
    if (ids && project) useNewsStore.getState().sync(source.kind, ids);
  }, [key, project, source.kind]);
  return null;
}

/** Follows every source for the open game. Mounted once in the shell. */
export function NewsWatch() {
  const projectId = useProjectId();
  useEffect(() => {
    if (projectId) useNewsStore.getState().open(projectId);
  }, [projectId]);
  if (!projectId) return null;
  return SOURCES.map((s) => <Watch key={s.kind} source={s} />);
}

/** Tabs holding something new, for the rail's dots. */
export function useNewAreas(): Partial<Record<AreaId, boolean>> {
  const fresh = useNewsStore((s) => s.fresh);
  const out: Partial<Record<AreaId, boolean>> = {};
  for (const s of SOURCES) if (fresh[s.kind]?.length) out[s.area] = true;
  return out;
}

/** Whether any of these kinds has something new (a tab inside a tab). */
export function useHasNew(...kinds: NewsKind[]): boolean {
  return useNewsStore((s) => kinds.some((k) => (s.fresh[k]?.length ?? 0) > 0));
}

/**
 * The ids of a kind that are new for this visit: once new, an id stays in the set while the
 * component is up, so a list doesn't reshuffle the moment the user looks at it.
 */
export function useNewIds(kind: NewsKind): ReadonlySet<string> {
  const fresh = useNewsStore((s) => s.fresh[kind]);
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set(fresh));
  if (fresh?.some((id) => !ids.has(id))) setIds(new Set([...ids, ...fresh]));
  return ids;
}

/**
 * The small dot on something new. Once it has been on screen for a moment it counts as seen:
 * the rail's dot goes, and this one stays until the user leaves, so they can still spot it.
 */
export function NewDot({
  kind,
  id,
  className,
}: {
  kind: NewsKind;
  /** The thing, or several that share one spot on screen (a Scenario and its chapters). */
  id: string | readonly string[];
  className?: string;
}) {
  const ids = typeof id === "string" ? [id] : id;
  const key = ids.join("\n");
  const fresh = useNewsStore((s) => ids.some((i) => s.fresh[kind]?.includes(i)));
  const was = useRef(false);
  if (fresh) was.current = true;
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !fresh) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(([e]) => {
      clearTimeout(timer);
      if (e?.isIntersecting)
        timer = setTimeout(() => {
          for (const i of key.split("\n")) useNewsStore.getState().seen(kind, i);
        }, 800);
    });
    io.observe(el);
    return () => {
      clearTimeout(timer);
      io.disconnect();
    };
  }, [fresh, kind, key]);
  if (!was.current) return null;
  return <NewMark ref={ref} className={className} />;
}

/** The dot itself, for a tab inside a tab that holds something new. */
export function NewMark({
  ref,
  className,
}: {
  ref?: Ref<HTMLSpanElement>;
  className?: string | undefined;
}) {
  return (
    <span
      ref={ref}
      role="img"
      aria-label="New"
      title="New"
      className={cn("inline-block size-2 shrink-0 rounded-full bg-warn", className)}
    />
  );
}
