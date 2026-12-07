import type { BuildDevice } from "@/data/project";
import type { AgentJob } from "@/generated/AgentJob";
import type { BuildRecord } from "@/generated/BuildRecord";
import type { BuildState } from "@/generated/BuildState";
import type { BuildStatus } from "@/generated/BuildStatus";
import type { DeviceAction } from "@/generated/DeviceAction";
import type { LogFrame } from "@/generated/LogFrame";
import type { LogLevel } from "@/generated/LogLevel";
import type { LogLine } from "@/generated/LogLine";
import type { PlatformId } from "@/generated/PlatformId";
import type { ReadyRow } from "@/generated/ReadyRow";
import type { ReadyStatus } from "@/generated/ReadyStatus";
import type { Target } from "@/generated/Target";
import type { TargetState } from "@/generated/TargetState";
import type { ToolSource } from "@/generated/ToolSource";
import type { ToolStatus } from "@/generated/ToolStatus";
import type { Tone } from "@/kit";

const MB = 1024 * 1024;

/** `1572864` → `1.5 MB`, `2048` → `2 KB` (the same as the core's reports). */
export function bytes(n: number): string {
  if (n >= MB) return `${(n / MB).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

/** A size change: `+1.2 MB`, `−300 KB`, or `""` for none. */
export function delta(d: number | undefined): string {
  if (!d) return "";
  return `${d > 0 ? "+" : "−"}${bytes(Math.abs(d))}`;
}

export function readyTone(status: ReadyStatus): Tone {
  return status === "ok"
    ? "ok"
    : status === "error"
      ? "bad"
      : status === "warn"
        ? "warn"
        : "neutral";
}

export function buildTone(status: BuildStatus): Tone {
  return status === "ok"
    ? "ok"
    : status === "failed"
      ? "bad"
      : status === "running"
        ? "iris"
        : "neutral";
}

/** One word or two for a build: `ok`, `failed checks`, `failed at Build`, `cancelled`. */
export function buildWord(r: Pick<BuildRecord, "status" | "step">): string {
  if (r.status !== "failed") return r.status;
  return r.step === "checks" ? "failed checks" : `failed at ${r.step ?? "start"}`;
}

/** `850 ms`, `12.3 s`, `2m 04s`. */
export function duration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

export const PLATFORM_LABEL: Record<PlatformId, string> = {
  web: "Web",
  android: "Android",
  ios: "iOS",
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
};

const STORE_LABEL: Record<string, string> = {
  itch: "itch.io",
  "google-play": "Google Play",
  "app-store": "App Store",
  steam: "Steam",
};

const NO_STORE: Record<PlatformId, string> = {
  web: "own host",
  android: "side-load",
  ios: "testers",
  macos: "direct download",
  windows: "direct download",
  linux: "direct download",
};

/** `Web · itch.io`, `Web · own host`, `Android · side-load`, `macOS · direct download`. */
export function targetLabel(t: Pick<Target, "platform" | "store">): string {
  const none = NO_STORE[t.platform];
  const store = t.store ? (STORE_LABEL[t.store] ?? t.store) : none;
  return `${PLATFORM_LABEL[t.platform]} · ${store}`;
}

export type SettingsGroup = "identity" | "settings" | "signing" | "budget";

/** The Settings group a Ready fix points at (`settings.buildCmd` → `settings`). */
export function groupOf(path: string): SettingsGroup | null {
  const head = path.split(".")[0];
  return head === "identity" || head === "settings" || head === "signing" || head === "budget"
    ? head
    : null;
}

/** A share of `total` as a percentage for a bar, at least a sliver when non-zero. */
export function share(part: number, total: number): number {
  if (total <= 0 || part <= 0) return 0;
  return Math.max(1, Math.round((part / total) * 100));
}

// ---------------------------------------------------------------------------------------------
// Devices (doc 16, Device)

/** A device Run can use: online, or an emulator that is off (Run boots it). */
export function usable(d: Pick<BuildDevice, "state">): boolean {
  return d.state === "online" || d.state === "off";
}

export function deviceTone(d: Pick<BuildDevice, "state">): Tone {
  return d.state === "online"
    ? "ok"
    : d.state === "booting"
      ? "iris"
      : d.state === "unauthorized" || d.state === "offline"
        ? "warn"
        : "neutral";
}

const KIND_LABEL: Record<BuildDevice["kind"], string> = {
  usb: "USB",
  wifi: "Wi-Fi",
  emulator: "emulator",
  virtual: "emulator · off",
  browser: "browser",
  local: "this computer",
};

/** `USB`, `Wi-Fi`, `emulator · off` (`simulator` on iOS); the state when it isn't usable. */
export function deviceWord(d: Pick<BuildDevice, "kind" | "state" | "platform">): string {
  let word = KIND_LABEL[d.kind];
  if (d.platform === "ios") word = word.replace("emulator", "simulator");
  if (d.state === "online" || d.state === "off") return word;
  return `${word} · ${d.state}`;
}

/** The Device page's buttons a device has (Run and Boot aside). */
export function deviceActions(
  d: Pick<BuildDevice, "kind" | "platform" | "id">,
): ReadonlySet<DeviceAction> {
  if (d.kind === "browser") return new Set(["restart", "devtools"]);
  if (d.kind === "local") return new Set(["restart", "stop", "devtools"]);
  const all: DeviceAction[] = [
    "restart",
    "stop",
    "install",
    "uninstall",
    "clear",
    "shot",
    "record",
    "stop-record",
    "mirror",
    "devtools",
  ];
  // An iPhone keeps an app's data until it's uninstalled.
  const iphone = d.platform === "ios" && !d.id.startsWith("sim:");
  const actions = new Set(all.filter((a) => !(iphone && a === "clear")));
  if (d.kind === "wifi" && d.platform === "android") actions.add("disconnect");
  return actions;
}

/** Whether a device can take a target: same platform (web targets run in browsers). */
export function fits(d: Pick<BuildDevice, "platform" | "kind">, platform: PlatformId): boolean {
  return platform === "web" ? d.kind === "browser" : d.platform === platform;
}

/** The left pane's list: devices for this target's platform first, the rest after. */
export function sortDevices<D extends BuildDevice>(
  devices: readonly D[],
  platform: PlatformId | undefined,
): { device: D; fits: boolean }[] {
  const all = devices.map((d) => ({ device: d, fits: !platform || fits(d, platform) }));
  return [...all.filter((d) => d.fits), ...all.filter((d) => !d.fits)];
}

export interface RunGroup<D> {
  label: "On this computer" | "Connected" | "Can boot" | "Browsers";
  devices: D[];
}

/** The Run menu: devices that can take the target, grouped; empty groups left out. */
export function runGroups<D extends BuildDevice>(
  devices: readonly D[],
  platform: PlatformId,
): RunGroup<D>[] {
  const mine = devices.filter((d) => fits(d, platform));
  const groups: RunGroup<D>[] = [
    { label: "On this computer", devices: mine.filter((d) => d.kind === "local") },
    {
      label: "Connected",
      devices: mine.filter(
        (d) => d.kind !== "virtual" && d.kind !== "browser" && d.kind !== "local",
      ),
    },
    { label: "Can boot", devices: mine.filter((d) => d.kind === "virtual") },
    { label: "Browsers", devices: mine.filter((d) => d.kind === "browser") },
  ];
  return groups.filter((g) => g.devices.length > 0);
}

/** The device Run uses: the last one if it's still usable, else the first usable one. */
export function pickRunDevice<D extends BuildDevice>(
  groups: readonly RunGroup<D>[],
  last: string | undefined,
): D | undefined {
  const all = groups.flatMap((g) => g.devices);
  return all.find((d) => d.id === last && usable(d)) ?? all.find(usable);
}

// ---------------------------------------------------------------------------------------------
// Logs

export type SourceFilter = "all" | "game" | "system";
export type LevelFilter = "all" | "warn" | "error";

/** Lines that pass the Logs filters: source, level (and above), and a search in text and tag. */
export function filterLogs(
  lines: readonly LogLine[],
  f: { source: SourceFilter; level: LevelFilter; search: string },
): LogLine[] {
  const q = f.search.trim().toLowerCase();
  return lines.filter(
    (l) =>
      (f.source === "all" || (f.source === "game") === (l.source === "game")) &&
      (f.level === "all" || l.level === "error" || (f.level === "warn" && l.level === "warn")) &&
      (!q || l.text.toLowerCase().includes(q) || (l.tag?.toLowerCase().includes(q) ?? false)),
  );
}

/** The frame to show for a line: the first in the project, else the first mapped, else the top. */
export function topFrame(frames: readonly LogFrame[] | undefined): LogFrame | undefined {
  if (!frames?.length) return undefined;
  return frames.find((f) => f.local) ?? frames.find((f) => f.mapped) ?? frames[0];
}

/** `src/shop.ts:118`. */
export function frameLabel(f: Pick<LogFrame, "file" | "line">): string {
  return `${f.file}:${f.line}`;
}

export const LEVEL_LETTER: Record<LogLevel, string> = {
  verbose: "V",
  debug: "D",
  info: "I",
  warn: "W",
  error: "E",
};

export const LEVEL_TONE: Record<LogLevel, Tone> = {
  verbose: "neutral",
  debug: "neutral",
  info: "info",
  warn: "warn",
  error: "bad",
};

/** `12:01:04.112` in local time. */
export function logTime(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}

/** The Make dock draft for "Fix with agent" on a log line. */
export function fixDraft(
  line: Pick<LogLine, "text" | "source" | "tag" | "frames">,
  target: string,
  device: string,
): string {
  const frames = (line.frames ?? [])
    .slice(0, 8)
    .map(
      (f) =>
        `  at ${f.func ? `${f.func} ` : ""}${frameLabel(f)}:${f.col}${f.mapped ? " (source-mapped)" : ""}`,
    );
  return [
    `Fix this error from the game on ${device} (target ${target}):`,
    `${line.source}${line.tag ? `/${line.tag}` : ""}: ${line.text}`,
    ...frames,
  ].join("\n");
}

/** Polyline points for a sparkline of `values` in a `w`×`h` box (0 at the bottom). */
export function sparkline(values: readonly number[], w: number, h: number): string {
  if (values.length < 2) return "";
  const max = Math.max(1, ...values);
  const step = w / (values.length - 1);
  return values
    .map((v, i) => {
      const y = h - (Math.max(0, v) / max) * h;
      return `${round(i * step)},${round(y)}`;
    })
    .join(" ");
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

/** The hierarchy as rows with their depth, children under their parent, in tree order. */
export function treeLines<N extends { id: string; parent?: string | undefined }>(
  nodes: readonly N[],
): { node: N; depth: number }[] {
  const ids = new Set(nodes.map((n) => n.id));
  const kids = new Map<string | undefined, N[]>();
  for (const n of nodes) {
    const parent = n.parent && ids.has(n.parent) ? n.parent : undefined;
    kids.set(parent, [...(kids.get(parent) ?? []), n]);
  }
  const out: { node: N; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | undefined, depth: number) => {
    for (const n of kids.get(parent) ?? []) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      out.push({ node: n, depth });
      walk(n.id, depth + 1);
    }
  };
  walk(undefined, 0);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Toolchains

export function toolTone(t: Pick<ToolStatus, "state" | "optional">): Tone {
  return t.state === "ok"
    ? "ok"
    : t.state === "old" || t.state === "licence"
      ? "warn"
      : t.optional
        ? "neutral"
        : "bad";
}

export const SOURCE_LABEL: Record<ToolSource, string> = {
  managed: "managed",
  system: "system",
  user: "your folder",
};

/** Tools whose folder the user can pick (`toolchain.locate`). */
export const LOCATABLE = new Set(["jdk", "android-sdk", "scrcpy", "xcode"]);

/**
 * What Build shows for the active platform: the route's target wins (and makes its platform the
 * active one), else the target last used on the active platform, else its first. An active
 * platform without targets (its last one removed) gives way to the first platform that has one.
 */
export function platformView(
  state: Pick<BuildState, "targets" | "active">,
  routeTarget: string | undefined,
): {
  platform: PlatformId | undefined;
  targets: BuildState["targets"];
  current?: BuildState["targets"][number];
} {
  const routed = state.targets.find((t) => t.target.id === routeTarget);
  const active = state.active.platform;
  const platform =
    routed?.target.platform ??
    (active && state.targets.some((t) => t.target.platform === active) ? active : undefined) ??
    state.targets[0]?.target.platform ??
    active;
  const targets = state.targets.filter((t) => t.target.platform === platform);
  const remembered = platform ? state.active.targets[platform] : undefined;
  const current = routed ?? targets.find((t) => t.target.id === remembered) ?? targets[0];
  return current ? { platform, targets, current } : { platform, targets };
}

/** A platform tab: a platform the game has targets for, in the core's platform order. */
export interface PlatformTab {
  id: PlatformId;
  label: string;
  targets: TargetState[];
}

/** The platform tabs: one per platform with at least one target. */
export function platformTabs(state: Pick<BuildState, "targets" | "platforms">): PlatformTab[] {
  return state.platforms
    .map((p) => ({
      id: p.id,
      label: p.label,
      targets: state.targets.filter((t) => t.target.platform === p.id),
    }))
    .filter((p) => p.targets.length > 0);
}

/**
 * A platform's rail status in plain words: what it is doing, else what's wrong, else its last
 * build. `tone` colours the dot.
 */
export function railStatus(
  targets: readonly TargetState[],
  running: string | undefined,
): { word: string; tone: Tone; live?: boolean } {
  if (targets.some((t) => t.target.id === running)) {
    return { word: "Building…", tone: "iris", live: true };
  }
  const todo = targets.reduce((n, t) => n + t.ready.filter((r) => r.status === "error").length, 0);
  if (todo > 0 || targets.some((t) => !t.readyOk)) {
    return { word: todo > 0 ? `${todo} to fix` : "Not ready", tone: "bad" };
  }
  const last = targets
    .flatMap((t) => t.builds.slice(0, 1))
    .sort((a, b) => b.started - a.started)[0];
  if (!last) return { word: "Ready", tone: "ok" };
  if (last.status === "failed") return { word: "Last build failed", tone: "bad" };
  return {
    word: last.download !== undefined ? `Built · ${bytes(last.download)}` : "Built",
    tone: "ok",
  };
}

/** One of the Options a target shows on top: the settings most people change. */
export interface QuickField {
  /** Dotted path into the target (`identity.name`, `settings.format`, `signing.team`). */
  path: string;
  label: string;
  kind: "text" | "select" | "switch";
  options?: readonly { value: string; label: string; hint?: string }[];
  /** What the core uses when the field is missing. */
  fallback?: string | boolean;
  hint?: string;
  mono?: boolean;
  placeholder?: string;
}

const NAME: QuickField = {
  path: "identity.name",
  label: "Game name",
  kind: "text",
  hint: "What players see under the icon or in the page title.",
};
const VERSION: QuickField = {
  path: "identity.version",
  label: "Version",
  kind: "text",
  hint: "What players see, e.g. 1.4.0. The build number goes up by itself.",
  placeholder: "1.0.0",
};
const ORIENTATION: QuickField = {
  path: "identity.orientation",
  label: "Orientation",
  kind: "select",
  fallback: "any",
  options: [
    { value: "any", label: "Any" },
    { value: "portrait", label: "Portrait" },
    { value: "landscape", label: "Landscape" },
  ],
};
const APP_ID: QuickField = {
  path: "identity.appId",
  label: "App id",
  kind: "text",
  mono: true,
  hint: "Reverse domain, e.g. com.studio.game. Stores use it to tell apps apart.",
  placeholder: "com.studio.game",
};
const DESKTOP_FORMATS: Partial<Record<PlatformId, QuickField["options"]>> = {
  macos: [
    { value: "dmg", label: "Disk image (.dmg)" },
    { value: "zip", label: "Zip" },
    { value: "dir", label: "App folder" },
  ],
  windows: [
    { value: "installer", label: "Installer (.exe)" },
    { value: "portable", label: "Portable .exe" },
    { value: "zip", label: "Zip" },
    { value: "msi", label: "MSI (Tauri)" },
    { value: "dir", label: "App folder" },
  ],
  linux: [
    { value: "appimage", label: "AppImage" },
    { value: "deb", label: "Debian package (.deb)" },
    { value: "tar", label: "Tarball" },
    { value: "dir", label: "App folder" },
  ],
};

/**
 * The Options on top of a target, by platform: few, in plain words, enough for most games. The
 * rest (permissions, SDK levels, budgets…) is under All settings.
 */
export function quickFields(platform: PlatformId): QuickField[] {
  switch (platform) {
    case "web":
      return [
        NAME,
        VERSION,
        {
          path: "settings.format",
          label: "Package as",
          kind: "select",
          fallback: "folder",
          options: [
            { value: "folder", label: "Folder", hint: "For your own host" },
            { value: "zip", label: "Zip", hint: "For itch.io and web portals" },
          ],
        },
        ORIENTATION,
      ];
    case "android":
      return [
        NAME,
        VERSION,
        APP_ID,
        {
          path: "settings.format",
          label: "Build as",
          kind: "select",
          fallback: "apk",
          options: [
            { value: "apk", label: "APK", hint: "Phones and side-loading" },
            { value: "aab", label: "App Bundle (.aab)", hint: "What Google Play wants" },
          ],
        },
        ORIENTATION,
      ];
    case "ios":
      return [
        NAME,
        VERSION,
        APP_ID,
        {
          path: "settings.format",
          label: "Build as",
          kind: "select",
          fallback: "simulator",
          options: [
            { value: "simulator", label: "Simulator", hint: "No signing needed" },
            { value: "device", label: "iPhone", hint: "Installs on your own phone" },
            { value: "ipa", label: "App Store (.ipa)", hint: "TestFlight and the App Store" },
          ],
        },
        {
          path: "signing.team",
          label: "Apple team",
          kind: "text",
          mono: true,
          hint: "Xcode › Settings › Accounts. Simulator builds don't need one.",
          placeholder: "N3MLJQ2JYA",
        },
        ORIENTATION,
      ];
    case "macos":
    case "windows":
    case "linux":
      return [
        NAME,
        VERSION,
        {
          path: "settings.format",
          label: "Package as",
          kind: "select",
          fallback:
            platform === "macos" ? "dmg" : platform === "windows" ? "installer" : "appimage",
          options: DESKTOP_FORMATS[platform] ?? [],
        },
        {
          path: "wrapper",
          label: "Shell",
          kind: "select",
          fallback: "electron",
          options: [
            { value: "electron", label: "Electron", hint: "Same everywhere, Steam-friendly" },
            { value: "tauri", label: "Tauri", hint: "Much smaller, needs Rust" },
          ],
        },
        {
          path: "settings.fullscreen",
          label: "Start full screen",
          kind: "switch",
          fallback: false,
        },
      ];
  }
}

/** The value at a dotted path of a target, else the field's fallback. */
export function quickValue(target: Target, field: QuickField): string | boolean | undefined {
  const v = at(target, field.path);
  return typeof v === "string" || typeof v === "boolean" ? v : field.fallback;
}

/**
 * The target with `value` at a dotted path (a copy). An empty string removes the key, so
 * optional fields go back to their default instead of being saved as `""`.
 */
export function setAt(target: Target, path: string, value: string | boolean): Target {
  const keys = path.split(".");
  const put = (obj: Record<string, unknown>, i: number): Record<string, unknown> => {
    const key = keys[i] ?? "";
    const next = { ...obj };
    if (i === keys.length - 1) {
      if (value === "") delete next[key];
      else next[key] = value;
    } else {
      const child = next[key];
      next[key] = put(
        child && typeof child === "object" ? (child as Record<string, unknown>) : {},
        i + 1,
      );
    }
    return next;
  };
  return put(target as unknown as Record<string, unknown>, 0) as unknown as Target;
}

/**
 * The Ready rows "Fix all" can do without asking: 0-token edits to the target (`apply`) and tool
 * installs. Accounts, signing, terminals and agent jobs need the user, so they stay as rows.
 */
export function autoFixes(rows: readonly ReadyRow[]): {
  apply: string[];
  install: string[];
} {
  const open = rows.filter((r) => r.status !== "ok" && r.fix);
  const args = (action: string) => [
    ...new Set(open.filter((r) => r.fix?.action === action).map((r) => r.fix?.arg ?? "")),
  ];
  return { apply: args("apply"), install: args("install") };
}

/** One Build agent job for the header's menu: `why` says what it needs first. */
export interface AgentJobItem {
  job: AgentJob;
  label: string;
  /** The build it is about (a fix: the last failed one; optimize: the last measured release). */
  build?: string;
  why?: string;
  suggested?: boolean;
}

/**
 * The agent jobs a target offers now (doc 16, Agents in Build): Ask Mosim's tags in Build.
 * `suggested` marks the ones the Ready card asks for.
 */
export function agentJobs(ts: TargetState): AgentJobItem[] {
  const failed = ts.builds.find((b) => b.status === "failed");
  const measured = ts.builds.find((b) => b.download !== undefined && b.profile !== "dev");
  const asked = new Set(
    ts.ready.filter((r) => r.status !== "ok" && r.fix?.action === "agent").map((r) => r.fix?.arg),
  );
  const items: AgentJobItem[] = [
    { job: "setup", label: "Set up target" },
    failed
      ? { job: "fix", label: `Fix the ${failed.profile} build`, build: failed.id }
      : { job: "fix", label: "Fix build", why: "no failed build" },
    measured
      ? { job: "optimize", label: "Optimize size", build: measured.id }
      : { job: "optimize", label: "Optimize size", why: "build a release first" },
    ts.target.store
      ? { job: "listing", label: "Write store listing" }
      : { job: "listing", label: "Write store listing", why: "pick a store first" },
    { job: "pipeline", label: "Write publish pipeline" },
    { job: "ci", label: "Write CI workflow" },
  ];
  return items.map((j) => (asked.has(j.job) && !j.why ? { ...j, suggested: true } : j));
}

/** An agent job's tag in Ask Mosim, by job id. */
export const JOB_LABEL: Record<string, string> = {
  setup: "Set up target",
  fix: "Fix build",
  optimize: "Optimize size",
  listing: "Write store listing",
  pipeline: "Write publish pipeline",
  ci: "Write CI workflow",
};

const JOB_WORDS: readonly [AgentJob, RegExp][] = [
  ["fix", /\b(fail(ed|s|ing)?|error|broken|crash(es|ed)?|fix)\b/i],
  ["optimize", /\b(size|smaller|too big|mb|optimi[sz]e|shrink|lighter)\b/i],
  ["listing", /\b(listing|description|keywords|store text|what's new|screenshots?)\b/i],
  ["ci", /\b(ci|github|workflow|actions)\b/i],
  ["pipeline", /\b(pipeline|publish|upload|release it|ship it)\b/i],
];

/**
 * The job an ask typed in Build runs when no tag was picked: the first whose words it uses and
 * that can run now, else Set up target (which reads the whole target).
 */
export function pickBuildJob(text: string, ts: TargetState): AgentJobItem {
  const jobs = agentJobs(ts);
  const setup = jobs[0] as AgentJobItem;
  for (const [job, words] of JOB_WORDS) {
    const item = jobs.find((j) => j.job === job);
    if (item && !item.why && words.test(text)) return item;
  }
  return setup;
}

/** The value at a dotted path (`identity.orientation`, `settings.usage.camera`). */
function at(value: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (v, k) => (v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined),
      value,
    );
}

/** `agentFilled` after the user's edits: a field the user changed is theirs now. */
export function stillAgentFilled(saved: Target, draft: Target): string[] {
  return (draft.agentFilled ?? []).filter(
    (f) => JSON.stringify(at(saved, f)) === JSON.stringify(at(draft, f)),
  );
}
