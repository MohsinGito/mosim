import { describe, expect, it } from "vitest";
import { madeIn } from "./made";

describe("madeIn", () => {
  it("lists the things a session's files are, one row per file or folder", () => {
    const rows = madeIn(
      [
        { id: "fight.one", at: "s/fight.scenario.ts", under: "fight" },
        { id: "fight", at: "s/fight.scenario.ts" },
        { id: "other", at: "s/other.scenario.ts" },
        { id: "player.jump", at: "content/config/player.json" },
        { id: "player.speed", at: "content/config/player.json" },
        { id: "hero", at: ".mosim/characters/hero/" },
        { id: "nowhere" },
      ],
      [
        "s/fight.scenario.ts",
        "content/config/player.json",
        ".mosim/characters/hero/moves/run.json",
      ],
    );
    expect(rows.map((r) => [r.thing.id, r.more])).toEqual([
      ["fight", 0],
      ["player.jump", 1],
      ["hero", 0],
    ]);
  });
});
