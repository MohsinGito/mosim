import { describe, expect, it } from "vitest";
import type { SessionRecord } from "@/generated/SessionRecord";
import { chatSession } from "./store";

const rec = (id: string, started: number, extra: Partial<SessionRecord> = {}) =>
  ({
    id,
    started,
    item: null,
    task: null,
    section: "play",
    job: "change",
    removed: false,
    ...extra,
  }) as SessionRecord;

describe("chatSession", () => {
  it("shows a task's newest session", () => {
    const sessions = [rec("a", 1, { task: "t1" }), rec("b", 2, { task: "t1" })];
    expect(chatSession("p|task:t1", sessions, {}, {})?.id).toBe("b");
  });

  it("finds a release's plan and the dock's own sessions, since New chat", () => {
    const sessions = [
      rec("plan", 1, { section: "release", job: "plan", item: "r1" }),
      rec("ask", 5, { item: "p|release:r1" }),
    ];
    expect(chatSession("p|release:r1", sessions, {}, {})?.id).toBe("ask");
    expect(chatSession("p|release:r1", sessions, {}, { "p|release:r1": 6 })).toBeUndefined();
  });

  it("shows a session started a moment ago before the list has it, and not a removed one", () => {
    const links = { "p|ui:shop": { session: "new", at: 1000 } };
    expect(chatSession("p|ui:shop", [], links, {}, 2000)).toEqual({ id: "new", record: undefined });
    expect(chatSession("p|ui:shop", [], links, {}, 1000 + 61_000)).toBeUndefined();
    expect(chatSession("p|session:x", [rec("x", 1, { removed: true })], {}, {})).toBeUndefined();
    expect(chatSession("p|session:y", [], {}, {})).toEqual({ id: "y", record: undefined });
  });
});
