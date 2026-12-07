import { describe, expect, it } from "vitest";
import { mentionAt } from "./MentionMenu";
import { promptReady, promptText } from "./PromptInput";

describe("promptText", () => {
  const files = [
    { label: "shot.png", path: "/Users/me/Desktop/shot.png" },
    { label: "game.apk", path: "/Users/me/Downloads/My Games/game.apk" },
    { label: "assets/", path: "/Users/me/proj/assets" },
  ];

  it("sends full paths where the names are", () => {
    const { text, paths } = promptText("fix @shot.png using @assets/", files);
    expect(text).toBe("fix /Users/me/Desktop/shot.png using /Users/me/proj/assets");
    expect(paths).toEqual(["/Users/me/Desktop/shot.png", "/Users/me/proj/assets"]);
  });

  it("quotes paths with spaces", () => {
    expect(promptText("read @game.apk", files).text).toBe(
      'read "/Users/me/Downloads/My Games/game.apk"',
    );
  });

  it("drops files whose name was deleted, and leaves other @words alone", () => {
    expect(promptText("ping @team", files)).toEqual({
      text: "ping @team",
      paths: [],
      refs: [],
      words: "ping @team",
    });
  });

  it("matches the longest label", () => {
    const both = [
      { label: "a.png", path: "/a.png" },
      { label: "a.png.bak", path: "/a.png.bak" },
    ];
    expect(promptText("@a.png.bak @a.png", both).text).toBe("/a.png.bak /a.png");
  });
});

it("gives the words without the files", () => {
  const files = [{ label: "game.apk", path: "/d/game.apk" }];
  expect(promptText("a cosy idle @game.apk like this", files).words).toBe("a cosy idle like this");
});

describe("promptReady", () => {
  it("waits only for files the text still mentions", () => {
    const files = [{ label: "pasted.png" }];
    expect(promptReady("look @pasted.png", files)).toBe(false);
    expect(promptReady("never mind", files)).toBe(true);
  });
});

describe("@ items", () => {
  const files = [
    { label: "Build the shop", ref: "task:shop" },
    { label: "shot.png", path: "/d/shot.png" },
  ];

  it("keeps an item's @title in the text and lists it with its ref", () => {
    const said = promptText("do @Build the shop like @shot.png", files);
    expect(said.text).toBe("do @Build the shop like /d/shot.png");
    expect(said.refs).toEqual(["Build the shop\ttask:shop"]);
    expect(said.paths).toEqual(["/d/shot.png"]);
    expect(said.words).toBe("do like");
  });

  it("is ready at once", () => {
    expect(promptReady("@Build the shop", [{ label: "Build the shop", ref: "task:shop" }])).toBe(
      true,
    );
  });
});

describe("mentionAt", () => {
  it("finds the words after an @ at the caret", () => {
    expect(mentionAt("fix @sho", 8, [])).toEqual({ at: 4, query: "sho" });
    expect(mentionAt("@", 1, [])).toEqual({ at: 0, query: "" });
    expect(mentionAt("fix @build shop", 15, [])).toEqual({ at: 4, query: "build shop" });
  });

  it("skips emails, new lines, picked tokens and text after them", () => {
    expect(mentionAt("me@home", 7, [])).toBeNull();
    expect(mentionAt("@a\nb", 4, [])).toBeNull();
    expect(mentionAt("@Shop and more", 14, ["Shop"])).toBeNull();
  });
});
