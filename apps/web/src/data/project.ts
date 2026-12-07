import type { AnimState } from "@/generated/AnimState";
import type { ArtRequest } from "@/generated/ArtRequest";
import type { BlueprintState } from "@/generated/BlueprintState";
import type { Board } from "@/generated/Board";
import type { BuildLog } from "@/generated/BuildLog";
import type { BuildState } from "@/generated/BuildState";
import type { CharacterEntry } from "@/generated/CharacterEntry";
import type { ChecksState } from "@/generated/ChecksState";
import type { ConfigsState } from "@/generated/ConfigsState";
import type { CostReport } from "@/generated/CostReport";
import type { DesignState } from "@/generated/DesignState";
import type { DeviceLogs } from "@/generated/DeviceLogs";
import type { DevicesState } from "@/generated/DevicesState";
import type { DirectionState } from "@/generated/DirectionState";
import type { DocEntry } from "@/generated/DocEntry";
import type { EditSummary } from "@/generated/EditSummary";
import type { ExportJob } from "@/generated/ExportJob";
import type { HandEdits } from "@/generated/HandEdits";
import type { IntakeState } from "@/generated/IntakeState";
import type { ItemSummary } from "@/generated/ItemSummary";
import type { MissingReport } from "@/generated/MissingReport";
import type { PlayableState } from "@/generated/PlayableState";
import type { ProcInfo } from "@/generated/ProcInfo";
import type { ProjectSummary } from "@/generated/ProjectSummary";
import type { ProjectsState } from "@/generated/ProjectsState";
import type { PtyInfo } from "@/generated/PtyInfo";
import type { PublishState } from "@/generated/PublishState";
import type { QueueState } from "@/generated/QueueState";
import type { ReleasesState } from "@/generated/ReleasesState";
import type { RetentionState } from "@/generated/RetentionState";
import type { RunState } from "@/generated/RunState";
import type { Section } from "@/generated/Section";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { SessionView } from "@/generated/SessionView";
import type { Skin } from "@/generated/Skin";
import type { StillsAsk } from "@/generated/StillsAsk";
import type { StudioProject } from "@/generated/StudioProject";
import type { JsonValue } from "@/generated/serde_json/JsonValue";
import type { ThumbsState } from "@/generated/ThumbsState";
import type { ToolchainsState } from "@/generated/ToolchainsState";
import { useApp } from "@/stores/app";
import { useTopic } from "./topics";

/** Topic names for the current project's data. */
export const topics = {
  projects: "projects",
  project: (id: string) => `project/${id}`,
  part: (id: string, part: string) => `project/${id}/${part}`,
};

export function useProjectId(): string | null {
  return useApp((s) => s.projectId);
}

/**
 * The current project's id once the core has it open, else `null`. Project topics subscribe
 * with this: after a launch or core restart the app remembers a project before the core has
 * reopened it, and subscribing then only gets an error.
 */
export function useOpenProjectId(): string | null {
  const id = useProjectId();
  const open = useProjects()?.open.some((p) => p.id === id) ?? false;
  return open ? id : null;
}

function usePart<T>(part: string): T | undefined {
  const id = useOpenProjectId();
  return useTopic<T>(id ? topics.part(id, part) : null);
}

export const useProjects = () => useTopic<ProjectsState>(topics.projects);
export function useProject(): ProjectSummary | undefined {
  const id = useOpenProjectId();
  return useTopic<ProjectSummary>(id ? topics.project(id) : null);
}
export const useContent = () => usePart<ItemSummary[]>("content");
export const useMissing = () => usePart<MissingReport>("missing");
export const useChecks = () => usePart<ChecksState>("checks");
export const useDirection = () => usePart<DirectionState>("direction");
/** Design: the docs folder by folder, each doc's state from its tasks. */
export const useBlueprint = () => usePart<BlueprintState>("blueprint");
export const useReleases = () => usePart<ReleasesState>("releases");
export const useDocs = () => usePart<DocEntry[]>("docs");
export const useKit = () => usePart<JsonValue>("kit");
export const useSections = () => usePart<Section[]>("sections");
export const useArt = () => usePart<ArtRequest[]>("art");
export const useCharacters = () => usePart<CharacterEntry[]>("characters");
/** A rigged character's body, moves and parts (doc 19); `null` subscribes to nothing. */
export function useAnim(id: string | null): AnimState | undefined {
  const project = useOpenProjectId();
  return useTopic<AnimState>(project && id ? topics.part(project, `anim/${id}`) : null);
}
export const useStudio = () => usePart<StudioProject[]>("studio");
/** Studio's video edits, newest first (plan `studio-video`). */
export const useStudioEdits = () => usePart<EditSummary[]>("studioEdits");
export const useStudioExports = () => usePart<ExportJob[]>("studioExports");
/** Stills of video edits agents asked Mosim's window to draw (`mosim video look`). */
export const useStudioStills = () => usePart<StillsAsk[]>("studioStills");
/** Studio's playable ads, newest first (plan `studio-content`, Phase 6). */
export const usePlayables = () => usePart<PlayableState[]>("playables");
/** Reskin (doc 28): every new skin with its cards and Before. */
export const useSkins = () => usePart<Skin[]>("skins");
export const useThumbs = () => usePart<ThumbsState>("thumbs");
export const useRun = () => usePart<RunState>("run");
/** Every agent session of the project, newest first (doc 10). */
export const useSessions = () => usePart<SessionRecord[]>("sessions");
/** A board by its key (a session id, `design:<doc>`…); `null` subscribes to nothing. */
export function useBoardOf(key: string | null | undefined): Board | undefined {
  const project = useOpenProjectId();
  return useTopic<Board>(project && key ? topics.part(project, `board/${key}`) : null);
}
/** A session's board (`.mosim/boards/<id>/`); `null` id subscribes to nothing. */
export const useSessionBoard = useBoardOf;
/** One session with its transcript; `null` id subscribes to nothing. */
export function useSession(id: string | null | undefined): SessionView | undefined {
  const project = useOpenProjectId();
  return useTopic<SessionView>(project && id ? topics.part(project, `session/${id}`) : null);
}
export const useCost = () => usePart<CostReport>("cost");
/** Game › Start: sources, coverage, the priced plan, jobs, questions (doc 15). */
export const useIntake = () => usePart<IntakeState>("intake");
/** Start › Design: the board, its frames, comments, approvals and sessions (doc 24). */
export const useDesign = () => usePart<DesignState>("design");
export const useQueue = () => usePart<QueueState>("queue");
/** Values the user set by hand (`.mosim/hand-edits.json`) and the ones an agent changed (doc 25). */
export const useHandEdits = () => usePart<HandEdits>("hand");
/** Build targets, their Ready rows and builds, and the build running now (doc 16). */
export const useBuild = () => usePart<BuildState>("build");
/** Configs (doc 18): every config file as knobs, other tabs' headline values, snapshots, scenarios. */
export const useConfigs = () => usePart<ConfigsState>("configs");
/** Retention (doc 22): the files, dev plays folded per player, and who drives fixes. */
export const useRetention = () => usePart<RetentionState>("retention");
/** The running (or last) build's log lines. */
export const useBuildLog = () => usePart<BuildLog>("build/log");
/** Publish pipelines, runs and accounts (doc 16). */
export const usePublish = () => usePart<PublishState>("publish");
/** The game's run commands (dev servers) and their processes. */
export const useProcs = () => usePart<ProcInfo[]>("procs");
/** A device that runs builds (phones, emulators, browsers; doc 16). */
export type { BuildDevice } from "@/generated/BuildDevice";
export type DevicesView = DevicesState;

/** Phones, emulators and browsers that can run builds (all projects, doc 16). */
export const useDevices = () => useTopic<DevicesView>("devices");
/** The Toolchains list, the install job and licences waiting for the user (doc 16). */
export const useToolchains = () => useTopic<ToolchainsState>("toolchains");
/**
 * A target's app on one device: logs, stats, the live link. Subscribing is what starts following
 * it, so only the Device page reads this. `null` reads nothing.
 */
export function useDeviceLogs(
  device: string | null | undefined,
  target: string | null | undefined,
): DeviceLogs | undefined {
  const project = useOpenProjectId();
  return useTopic<DeviceLogs>(
    project && device && target ? topics.part(project, `device/${device}/${target}`) : null,
  );
}
/** Terminals (all projects). */
export const useTerminals = () => useTopic<PtyInfo[]>("terminals");

/** Content items of one kind (`ui`, `moment`, `sound`…), from the content topic. */
export function useItems(kind: string): ItemSummary[] | undefined {
  const content = useContent();
  return content?.filter((i) => i.kind === kind);
}
