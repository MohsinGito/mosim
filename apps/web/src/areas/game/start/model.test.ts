import { describe, expect, it } from "vitest";
import type { DesignJob } from "@/generated/DesignJob";
import type { DesignState } from "@/generated/DesignState";
import type { IntakeJob } from "@/generated/IntakeJob";
import type { NeededTool } from "@/generated/NeededTool";
import type { Source } from "@/generated/Source";
import { boardDrawing, canCopy, installableSize, isWorking, mb, sourceStatus } from "./model";

const source = (patch: Partial<Source>): Source => ({
  id: "pitch-md",
  kind: "doc",
  name: "pitch.md",
  origin: "pitch.md",
  added: 1,
  files: [],
  steps: [],
  findings: [],
  digests: [],
  scanned: true,
  media: [],
  ...patch,
});

const study = (status: IntakeJob["status"]): IntakeJob => ({
  session: "s1",
  status,
  cost: 0,
  started: 1,
});

const design = (patch: Partial<DesignState>): DesignState =>
  ({
    board: {
      dir: ".mosim/design/board",
      items: [],
      changed: [],
      removed: [],
      planned: false,
      issues: [],
    },
    approved: false,
    changes: 0,
    total: 0,
    ...patch,
  }) as DesignState;

const job = (status: DesignJob["status"]): DesignJob => ({
  session: "d1",
  status,
  cost: 0,
  started: 1,
});

describe("start steps", () => {
  it("offers a copy only for a brought folder", () => {
    expect(canCopy([source({ kind: "folder" })])).toBe(true);
    expect(canCopy([source({ kind: "link" }), source({ kind: "idea" })])).toBe(false);
  });

  it("says when the board is being drawn", () => {
    expect(boardDrawing(design({ boardJob: job("running") }))).toBe(true);
    expect(boardDrawing(design({ boardJob: job("done") }))).toBe(false);
    expect(boardDrawing(undefined)).toBe(false);
  });

  it("says when a job is at work", () => {
    expect(isWorking(study("running")) && !isWorking(study("waiting"))).toBe(true);
  });
});

describe("words", () => {
  it("statuses read plainly", () => {
    expect(
      sourceStatus(
        source({ scanned: false, steps: [{ name: "fetch page", status: "running", needs: [] }] }),
      ),
    ).toEqual({ label: "reading", tone: "busy" });
    expect(
      sourceStatus(
        source({
          steps: [{ name: "extract text", status: "failed", detail: "unreadable", needs: [] }],
        }),
      ),
    ).toEqual({ label: "unreadable", tone: "bad" });
    expect(
      sourceStatus(
        source({ kind: "app", steps: [{ name: "unpack", status: "skipped", needs: [] }] }),
      ).tone,
    ).toBe("warn");
    // Noted, not read: the agent brings it in; a folder already in .mosim/reference is listed.
    expect(sourceStatus(source({ kind: "folder", path: "/study/.mosim" }))).toEqual({
      label: "for the agent",
      tone: "ok",
    });
    expect(sourceStatus(source({ kind: "folder" }))).toEqual({ label: "in .mosim", tone: "ok" });
  });
});

describe("tools", () => {
  const tool = (patch: Partial<NeededTool>): NeededTool => ({
    id: "pdftotext",
    label: "pdftotext (Poppler)",
    purpose: "Reads PDF docs",
    sizeMb: 60,
    command: "brew install poppler",
    auto: true,
    sources: ["pitch-pdf"],
    sourceNames: ["pitch.pdf"],
    installing: false,
    ...patch,
  });

  it("says what a source waits for and what Install all downloads", () => {
    expect(
      sourceStatus(
        source({
          digests: [],
          steps: [{ name: "extract text", status: "skipped", needs: ["pdftotext"] }],
        }),
      ),
    ).toEqual({ label: "waiting for pdftotext", tone: "warn" });
    expect(
      installableSize([
        tool({}),
        tool({ id: "cpp2il", sizeMb: 17 }),
        tool({ id: "chrome", sizeMb: 500, auto: false }),
        tool({ id: "ffmpeg", sizeMb: 200, installing: true }),
      ]),
    ).toBe(77);
    expect(mb(77)).toBe("about 77 MB");
    expect(mb(1250)).toBe("about 1.3 GB");
  });
});
