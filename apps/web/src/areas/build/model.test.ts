import { describe, expect, it } from "vitest";
import type { LogLine } from "@/generated/LogLine";
import type { ReadyRow } from "@/generated/ReadyRow";
import type { Target } from "@/generated/Target";
import type { TargetState } from "@/generated/TargetState";
import {
  agentJobs,
  autoFixes,
  filterLogs,
  frameLabel,
  pickBuildJob,
  platformView,
  quickFields,
  quickValue,
  setAt,
  stillAgentFilled,
  topFrame,
} from "./model";

describe("build model", () => {
  it("drops agent marks from fields the user changed", () => {
    const saved = {
      identity: { name: "G", orientation: "portrait" },
      settings: { permissions: ["INTERNET"] },
      agentFilled: ["identity.orientation", "settings.permissions"],
    } as unknown as Target;
    const draft = { ...saved, identity: { name: "G", orientation: "landscape" } } as Target;
    expect(stillAgentFilled(saved, draft)).toEqual(["settings.permissions"]);
  });

  it("offers agent jobs with what each needs first", () => {
    const ts = {
      target: { id: "android", platform: "android", identity: {}, settings: {} },
      ready: [],
      readyOk: true,
      builds: [
        { id: "b3", status: "ok", profile: "dev", download: 10 },
        { id: "b2", status: "failed", profile: "release" },
        { id: "b1", status: "ok", profile: "release", download: 20 },
      ],
    } as unknown as TargetState;
    const jobs = agentJobs(ts);
    expect(jobs.map((j) => [j.job, j.build ?? j.why])).toEqual([
      ["setup", undefined],
      ["fix", "b2"],
      ["optimize", "b1"],
      ["listing", "pick a store first"],
      ["pipeline", undefined],
      ["ci", undefined],
    ]);
  });

  it("marks the jobs the Ready card asks for and picks a job from what was typed", () => {
    const ts = {
      target: { id: "web", platform: "web", identity: {}, settings: {} },
      ready: [
        { id: "p", status: "todo", fix: { label: "", action: "agent", arg: "pipeline" } },
        { id: "l", status: "todo", fix: { label: "", action: "agent", arg: "listing" } },
        { id: "c", status: "ok", fix: { label: "", action: "agent", arg: "ci" } },
      ],
      readyOk: true,
      builds: [{ id: "b1", status: "failed", profile: "release" }],
    } as unknown as TargetState;
    // Listing can't run without a store, so it isn't suggested; CI's row is fine.
    expect(
      agentJobs(ts)
        .filter((j) => j.suggested)
        .map((j) => j.job),
    ).toEqual(["pipeline"]);
    expect(pickBuildJob("why did it fail?", ts)).toMatchObject({ job: "fix", build: "b1" });
    expect(pickBuildJob("publish it to itch", ts).job).toBe("pipeline");
    expect(pickBuildJob("make it smaller", ts).job).toBe("setup");
    expect(pickBuildJob("set the orientation to portrait", ts).job).toBe("setup");
  });
});

const line = (
  seq: number,
  level: LogLine["level"],
  source: string,
  text: string,
  tag?: string,
): LogLine => ({ seq, time: 0, level, source, text, ...(tag ? { tag } : {}) });

describe("logs", () => {
  const lines = [
    line(1, "info", "game", "boot 812 ms"),
    line(2, "warn", "android", "slow frame", "Choreographer"),
    line(3, "error", "game", "TypeError: reward is undefined"),
    line(4, "debug", "android", "gc"),
  ];
  const seqs = (l: LogLine[]) => l.map((x) => x.seq);

  it("filters by source, level and search", () => {
    const all = { source: "all", level: "all", search: "" } as const;
    expect(seqs(filterLogs(lines, all))).toEqual([1, 2, 3, 4]);
    expect(seqs(filterLogs(lines, { ...all, source: "game" }))).toEqual([1, 3]);
    expect(seqs(filterLogs(lines, { ...all, source: "system" }))).toEqual([2, 4]);
    expect(seqs(filterLogs(lines, { ...all, level: "warn" }))).toEqual([2, 3]);
    expect(seqs(filterLogs(lines, { ...all, level: "error" }))).toEqual([3]);
    expect(seqs(filterLogs(lines, { ...all, search: "choreo" }))).toEqual([2]);
    expect(seqs(filterLogs(lines, { ...all, search: " REWARD " }))).toEqual([3]);
  });

  it("prefers frames in the project", () => {
    const f = (file: string, mapped: boolean, local: boolean) => ({
      file,
      line: 1,
      col: 2,
      mapped,
      local,
    });
    expect(topFrame(undefined)).toBeUndefined();
    expect(topFrame([])).toBeUndefined();
    expect(topFrame([f("a.js", false, false), f("src/b.ts", true, true)])?.file).toBe("src/b.ts");
    expect(topFrame([f("a.js", false, false), f("lib/c.ts", true, false)])?.file).toBe("lib/c.ts");
    expect(topFrame([f("a.js", false, false)])?.file).toBe("a.js");
    expect(frameLabel({ file: "src/shop.ts", line: 118 })).toBe("src/shop.ts:118");
  });
});

describe("platformView", () => {
  const t = (id: string, platform: "web" | "android") =>
    ({ target: { id, platform } }) as unknown as Parameters<
      typeof platformView
    >[0]["targets"][number];
  const targets = [t("android", "android"), t("android-play", "android"), t("web", "web")];

  it("lets the route's target pick the platform", () => {
    const v = platformView(
      { targets, active: { platform: "android", targets: {}, profiles: {} } },
      "web",
    );
    expect(v.platform).toBe("web");
    expect(v.current?.target.id).toBe("web");
  });
});

describe("autoFixes", () => {
  const row = (status: ReadyRow["status"], action?: string, arg = "x") =>
    ({
      id: `${action}-${arg}`,
      label: "",
      status,
      detail: "",
      ...(action ? { fix: { label: "", action, arg } } : {}),
    }) as ReadyRow;

  it("picks 0-token edits and installs, once each, and leaves the rest to the user", () => {
    const fixes = autoFixes([
      row("error", "install", "jdk"),
      row("warn", "install", "jdk"),
      row("warn", "apply", "capabilities"),
      row("error", "account", "play"),
      row("todo", "agent", "setup"),
      row("ok", "apply", "engine"),
      row("error"),
    ]);
    expect(fixes).toEqual({ apply: ["capabilities"], install: ["jdk"] });
  });
});

describe("quick options", () => {
  const target = {
    id: "ios",
    platform: "ios",
    identity: { name: "Wren", version: "1.0.0", build: 3 },
    settings: { format: "device" },
    budget: {},
  } as unknown as Target;

  it("reads values with fallbacks and writes copies, dropping empty optional fields", () => {
    const field = (path: string) => {
      const f = quickFields("ios").find((q) => q.path === path);
      if (!f) throw new Error(`no ${path}`);
      return f;
    };
    expect(quickValue(target, field("settings.format"))).toBe("device");
    expect(quickValue(target, field("identity.orientation"))).toBe("any");
    expect(quickValue(target, field("signing.team"))).toBeUndefined();
    const named = setAt(target, "identity.name", "Wren Hollow");
    expect(named.identity).toEqual({ name: "Wren Hollow", version: "1.0.0", build: 3 });
    expect(target.identity.name).toBe("Wren");
    const signed = setAt(target, "signing.team", "N3ML");
    expect(signed.signing).toEqual({ team: "N3ML" });
    expect(setAt(signed, "signing.team", "").signing).toEqual({});
  });
});
