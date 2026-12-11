import { describe, expect, it } from "vitest";
import type { ArtRequest } from "@/generated/ArtRequest";
import type { SessionRecord } from "@/generated/SessionRecord";
import { helperPictures, helperState, helpersOf } from "./spawned";

const s = (o: Partial<SessionRecord>): SessionRecord =>
  ({
    id: "x",
    status: "running",
    started: 0,
    cost: 0,
    costKnown: false,
    spawnedBy: null,
    removed: false,
    item: null,
    task: "",
    ...o,
  }) as SessionRecord;

const art = (id: string, versions: [number, string[]][]): ArtRequest =>
  ({ id, versions: versions.map(([version, images]) => ({ version, images })) }) as ArtRequest;

describe("helpersOf", () => {
  it("finds the agents a session started and theirs, oldest first, without removed ones", () => {
    const list = [
      s({ id: "main" }),
      s({ id: "gem", spawnedBy: "main", started: 3 }),
      s({ id: "coin", spawnedBy: "main", started: 1 }),
      s({ id: "deep", spawnedBy: "coin", started: 5 }),
      s({ id: "gone", spawnedBy: "main", removed: true }),
      s({ id: "other", spawnedBy: "else" }),
    ];
    expect(helpersOf(list, "main").map((h) => h.id)).toEqual(["coin", "gem", "deep"]);
  });
});

describe("helper pictures", () => {
  it("shows only the images of the version each helper draws", () => {
    const h = s({ id: "gem", item: "icons/gem", version: 2 });
    const arts = [
      art("icons/gem", [
        [3, ["c.png"]],
        [2, ["b.png", "b2.png"]],
        [1, ["a.png"]],
      ]),
    ];
    expect(helperPictures([h], arts)).toEqual([
      { helper: "gem", request: "icons/gem", path: "b.png" },
      { helper: "gem", request: "icons/gem", path: "b2.png" },
    ]);
  });

  it("falls back to the newest version, and skips helpers with no art", () => {
    const arts = [art("icons/gem", [[3, ["c.png"]]])];
    expect(helperPictures([s({ id: "g", item: "icons/gem" }), s({ id: "n" })], arts)).toEqual([
      { helper: "g", request: "icons/gem", path: "c.png" },
    ]);
  });

  it("names where a helper is", () => {
    expect(helperState(s({ status: "checking" }))).toBe("drawing");
    expect(helperState(s({ status: "stopped" }))).toBe("stopped");
    expect(helperState(s({ status: "done" }))).toBe("done");
  });
});
