import { describe, expect, it } from "vitest";
import { KIT, kitScript, partName, readMessage, touchWords, withAnswer } from "./mockupKit";

describe("mockup kit", () => {
  it("reads only its own, well-formed messages", () => {
    expect(readMessage(null)).toBeNull();
    expect(readMessage({ kind: "close" })).toBeNull();
    expect(readMessage({ kit: KIT, kind: "close" })).toEqual({ kit: KIT, kind: "close" });
    expect(readMessage({ kit: KIT, kind: "answer", ask: "Layout?", answers: ["Grid", 3] })).toEqual(
      { kit: KIT, kind: "answer", ask: "Layout?", answers: ["Grid"] },
    );
    const touch = readMessage({
      kit: KIT,
      kind: "touch",
      touched: { selector: "#buy", tag: "BUTTON", text: "Buy", box: { x: 10.4, y: 2, w: -5 } },
    });
    expect(touch).toEqual({
      kit: KIT,
      kind: "touch",
      touched: {
        selector: "#buy",
        tag: "button",
        text: "Buy",
        label: "",
        box: { x: 10, y: 2, w: 0, h: 0 },
      },
    });
  });

  it("keeps and clears a choice's picks", () => {
    const a = withAnswer(undefined, "Layout?", ["Grid"]);
    expect(a).toEqual({ "Layout?": ["Grid"] });
    expect(withAnswer(a, "Layout?", [])).toEqual({});
  });

  it("names what was touched for the agent", () => {
    const t = {
      selector: "#buy",
      tag: "button",
      text: "Buy now",
      label: "",
      box: { x: 5, y: 6, w: 7, h: 8 },
    };
    expect(partName(t)).toBe('the "Buy now" button');
    const w = touchWords(t, { file: ".mosim/b/mockups/shop.html", id: "shop", size: [390, 844] });
    expect(w.what).toBe('the "Buy now" button');
    expect(w.detail.join("\n")).toContain("`.mosim/b/mockups/shop.html`");
    expect(w.detail.join("\n")).toContain("x 5–12, y 6–14 of the 390×844 px mockup");
    const words = touchWords({ ...t, picked: "Gold" }, { file: "f", id: "i", size: [1, 1] });
    expect(words.what).toBe('the words "Gold"');
  });

  it("makes a script that can't end early inside the page", () => {
    const s = kitScript({ "</script><b>": ["x"] });
    expect(s.startsWith("<script data-mosim-kit>")).toBe(true);
    expect(s.indexOf("</script>")).toBe(s.length - "</script>".length);
  });
});
