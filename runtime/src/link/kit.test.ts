import { describe, expect, it } from "vitest";
import { makeKit, Superseded } from "./kit";

describe("makeKit", () => {
  it("stops a run once a newer Scenario starts", async () => {
    const frames: (() => void)[] = [];
    const deps = { canvas: () => undefined, frame: (done: () => void) => frames.push(done) };
    const old = makeKit(deps);
    const waiting = old.until(() => false, "never");
    const fresh = makeKit(deps);
    frames.shift()?.();
    await expect(waiting).rejects.toBeInstanceOf(Superseded);
    const going = fresh.frames(1);
    frames.shift()?.();
    await expect(going).resolves.toBeUndefined();
  });
});
