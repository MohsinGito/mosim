import { contentFromFiles, Economy, type Json } from "@mosim/runtime";
import { describe, expect, it } from "vitest";
import {
  currencySentence,
  levelSentence,
  minutesToLevel,
  simulate,
  sinkSentence,
  unlockSentence,
} from "./sim";

function economy(files: Record<string, Json>) {
  const c = contentFromFiles(files);
  return {
    eco: new Economy(
      () => c.economy,
      () => c.curves,
    ),
    curves: Object.keys(c.curves),
  };
}

const base: Record<string, Json> = {
  "economy/currencies.json": {
    currencies: [
      { id: "gold", name: "Gold", start: 100 },
      { id: "gems", name: "Gems", start: 20 },
      { id: "xp", kind: "xp" },
    ],
  },
  "economy/sources.json": {
    sources: [
      { id: "level.complete", gives: { gold: 50, xp: 100 }, per: "level" },
      { id: "daily.login", currency: "gems", amount: 5, per: "day" },
      { id: "mystery", gold: 999 },
    ],
  },
  "economy/sinks.json": {
    sinks: [
      { id: "sword.upgrade", name: "Sword upgrade", curve: "upgrade-cost", currency: "gold" },
      { id: "castle", name: "Castle", costs: { gems: 1000 } },
    ],
  },
  "economy/unlocks.json": {
    unlocks: [
      { id: "arena", name: "Arena", track: "level", at: 5 },
      { id: "raids", name: "Raids", track: "level", at: 500 },
    ],
  },
  "economy/tuning.json": {
    tuning: [
      { id: "sim.days", value: 7 },
      { id: "sim.sessionsPerDay", value: 2 },
      { id: "sim.levelsPerSession", value: 2 },
      { id: "sim.minutesPerSession", value: 10 },
    ],
  },
  "economy/curves/player-xp.csv": "level,xp\n1,200\n2,300\n3,400\n4,500\n5,600\n6,700\n",
  "economy/curves/upgrade-cost.csv": "level,cost\n1,100\n2,200\n3,400\n",
};

describe("simulate", () => {
  it("plays sessions, levels by the XP curve and buys tiers in order", () => {
    const { eco, curves } = economy(base);
    const r = simulate(eco, curves);
    expect(r.settings).toMatchObject({ days: 7, sessionsPerDay: 2, levelsPerSession: 2 });
    expect(r.xpCurve).toBe("player-xp");
    expect(r.days).toHaveLength(7);
    // Day 1: 2 sessions × 2 levels × 50 gold, 5 gems once a day.
    expect(r.days[0]?.earned).toEqual({ gold: 200, xp: 400, gems: 5 });
    // Session 1 earns 200 XP: level 1's 200 is covered, so the player is level 2; 400 isn't 500.
    expect(r.levels.slice(0, 3)).toEqual([2, 2, 3]);
    // Tier 1 (100) right away from the 100 start + 100 earned; tier 2 (200) and 3 (400) later.
    const sword = r.sinks.find((s) => s.id === "sword.upgrade");
    expect(sword).toMatchObject({ bought: 3, tiers: 3, first: { session: 1, day: 1 } });
    expect(r.unlocks.find((u) => u.id === "arena")?.day).not.toBeNull();
    expect(r.skipped).toEqual(["mystery"]);
  });

  it("warns about piles, out-of-reach sinks and unlocks, and skipped sources", () => {
    const { eco, curves } = economy(base);
    const kinds = simulate(eco, curves).warnings.map((w) => `${w.kind} ${w.ref ?? ""}`.trim());
    expect(kinds).toContain("inflation currency:gold");
    expect(kinds).toContain("unaffordable sink:castle");
    expect(kinds).toContain("unreached unlock:raids");
    expect(kinds).toContain("skipped");
  });

  it("counts levels played when there is no XP curve, and caps balances", () => {
    const { eco, curves } = economy({
      "economy/currencies.json": { currencies: [{ id: "energy", start: 5, cap: 10 }] },
      "economy/sources.json": {
        sources: [{ id: "tick", currency: "energy", amount: 4, per: "session" }],
      },
    });
    const r = simulate(eco, curves, {
      days: 2,
      sessionsPerDay: 3,
      minutesPerSession: 5,
      levelsPerSession: 1,
    });
    expect(r.xpCurve).toBeNull();
    expect(r.levels).toEqual([2, 3, 4, 5, 6, 7]);
    expect(r.days.map((d) => d.balance.energy)).toEqual([10, 10]);
    expect(minutesToLevel(r, 4)).toBe(15);
    expect(minutesToLevel(r, 99)).toBeNull();
  });
});

describe("sentences", () => {
  it("say what happens in plain words", () => {
    const { eco, curves } = economy(base);
    const r = simulate(eco, curves);
    expect(currencySentence(eco, r, "gems")).toBe("20 to start, players earn about 5 a day.");
    expect(currencySentence(eco, r, "gold")).toMatch(
      /^100 to start, players earn about 200 a day, spend about \d+\. Gold piles up/,
    );
    expect(sinkSentence(r, "sword.upgrade")).toBe(
      "First bought on day 1 (session 1); 3 of 3 tiers by day 7.",
    );
    expect(sinkSentence(r, "castle")).toBe("First bought not within 7 days.");
    expect(unlockSentence(r, "raids")).toBe("Reached not within 7 days");
    expect(levelSentence(r, 6)).toBe("Level 5 takes about 1.2 h of play.");
  });
});

describe("big economies", () => {
  it("simulate thousands of sources and sinks without freezing the tab", () => {
    const sources = Array.from({ length: 3000 }, (_, i) => ({
      id: `reward.${i}`,
      currency: "gold",
      amount: 10,
      per: i % 2 ? "level" : "session",
    }));
    const sinks = Array.from({ length: 2000 }, (_, i) => ({
      id: `buy.${i}`,
      currency: "gold",
      amount: 1_000_000 + i,
    }));
    const { eco, curves } = economy({
      "economy/currencies.json": { currencies: [{ id: "gold", start: 0 }] },
      "economy/sources.json": { sources },
      "economy/sinks.json": { sinks },
    });
    const t = performance.now();
    const r = simulate(eco, curves);
    expect(r.days).toHaveLength(30);
    // Was seconds when every play looked each source up by scanning the list.
    expect(performance.now() - t).toBeLessThan(1500);
  });
});
