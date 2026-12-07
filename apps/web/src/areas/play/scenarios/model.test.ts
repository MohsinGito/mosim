import { describe, expect, it } from "vitest";
import type { Scenario } from "@/generated/Scenario";
import { chaptersOf, groupScenarios, scenariosFor } from "./model";

const scenario = (id: string, name: string, chapterOf?: string): Scenario => ({
  id,
  name,
  path: `.mosim/scenarios/gameplay/${(chapterOf ?? id).split(".")[0]}.scenario.ts`,
  group: "gameplay",
  ...(chapterOf ? { chapterOf } : {}),
  link: "ok",
  problems: [],
  play: "not-checked",
  playProblems: [],
  takes: [],
  events: [],
});

describe("groupScenarios", () => {
  it("lists one card per Scenario, by name, without its chapters", () => {
    const list = [
      scenario("night.wipe", "The wipe", "night"),
      scenario("shop", "Shop"),
      scenario("night", "The Last Night"),
      scenario("night.slam", "First slam", "night"),
    ];
    const [group] = groupScenarios(list, "all", "");
    expect(group?.items.map((s) => s.id)).toEqual(["shop", "night"]);
    expect(chaptersOf(list, "night").map((s) => s.id)).toEqual(["night.wipe", "night.slam"]);
  });
  it("finds a Scenario by one of its chapters' names", () => {
    const list = [
      scenario("night", "The Last Night"),
      scenario("night.slam", "First slam", "night"),
    ];
    const [group] = groupScenarios(list, "all", "slam");
    expect(group?.items.map((s) => s.id)).toEqual(["night"]);
  });
});

describe("scenariosFor", () => {
  it("puts the Scenario most of the changed knobs name first", () => {
    const list = [
      scenario("night", "The Last Night"),
      scenario("night.assault", "Vesper's assault", "night"),
      scenario("shop", "Shop"),
    ];
    const knobs = [{ see: "night.assault" }, { see: "night.assault" }, { see: "night" }, {}];
    expect(scenariosFor(list, knobs).map((s) => s.id)).toEqual(["night.assault", "night"]);
  });
});
