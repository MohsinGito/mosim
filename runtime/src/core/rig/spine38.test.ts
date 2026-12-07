/**
 * Spine 3.8 fixtures (doc 19, engine split): the 21 learning samples posed by Mosim match the numbers
 * Spine's own 3.8 runtime gave for every move at 6 times (bones, shown looks, colours, draw order,
 * picture corners, dark tints). The numbers were dumped by the oracle outside the repo
 * (`~/.mosim/spine-oracle/v38/run.mjs dump`) and stored next to the samples, so this test needs
 * no oracle. Skipped when the learning folder is not there. Joints moved by paths (power 7) are
 * compared too.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { applyClip, drawList, fromSpineJson, isSpine3, type Region, Rig } from "./index";

const here = dirname(fileURLToPath(import.meta.url));
const learning = join(here, "../../../../docs/learning/Encyrption_Examples_For_Learning");
const examples = join(learning, "examples");
const stored = join(learning, "oracle/spine-3.8.json.gz");

/** Outfits worn besides the base, as when the numbers were taken. */
const SKINS: Record<string, string[]> = {
  "goblins-pro": ["goblin"],
  "goblins-ess": ["goblin"],
  "mix-and-match-pro": ["full-skins/girl"],
};

interface Slot {
  slot: string;
  att: string | null;
  color: number[];
  dark?: number[];
  v?: number[];
}
interface Frame {
  t: number;
  bones: Record<string, number[]>;
  slots: Slot[];
}
type Oracle = Record<string, Record<string, Frame[] | { onPath: string[] }>>;

function samples(): { name: string; file: string }[] {
  const out: { name: string; file: string }[] = [];
  for (const dir of readdirSync(examples)) {
    const ex = join(examples, dir, "export");
    if (!existsSync(ex)) continue;
    for (const f of readdirSync(ex)) {
      if (f.endsWith(".json")) out.push({ name: f.slice(0, -5), file: join(ex, f) });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** A 1 × 1 picture: region corners then land at the look's own size. */
const unit = (image: string): Region => ({
  name: image,
  page: "p",
  x: 0,
  y: 0,
  w: 1,
  h: 1,
  rotate: 0,
  offX: 0,
  offY: 0,
  origW: 1,
  origH: 1,
  pageW: 1,
  pageH: 1,
});

/** Differences between Mosim's pose and Spine's numbers for one sample. */
function differences(file: string, name: string, oracle: Oracle[string]): string[] {
  const data = fromSpineJson(JSON.parse(readFileSync(file, "utf8")), name);
  const rig = new Rig(data);
  rig.wear(SKINS[name] ?? []);
  const issues: string[] = [];
  for (const [move, frames] of Object.entries(oracle)) {
    if (move === "") continue;
    const clip = data.clip(move);
    if (!clip) {
      issues.push(`${move}: missing`);
      continue;
    }
    for (const f of frames as Frame[]) {
      rig.pose();
      applyClip(rig, clip, f.t, { pieces: true });
      rig.update(0, "off");
      const at = `${name} ${move}@${f.t.toFixed(3)}`;
      data.joints.forEach((j, i) => {
        const want = f.bones[j.name];
        if (!rig.active[i] || !want) {
          if (rig.active[i] || want) issues.push(`${at} ${j.name} active differs`);
          return;
        }
        const got = rig.world.subarray(i * 6, i * 6 + 6);
        // Matrix exactly; positions relative to their size (float32 in Spine).
        const e = Math.max(
          ...want.map(
            (w, k) => Math.abs(w - (got[k] ?? 0)) / (k >= 4 ? Math.max(1, Math.abs(w)) : 1),
          ),
        );
        if (e > 1e-4) issues.push(`${at} ${j.name} off ${e.toExponential(2)}`);
      });
      const shown = rig.order.filter((p) => rig.active[data.pieces[p]?.joint ?? 0]);
      const want = f.slots.map((s) => s.slot).join();
      if (shown.map((p) => data.pieces[p]?.name).join() !== want) issues.push(`${at} draw order`);
      const drawn = new Map<number, Float32Array>();
      for (const c of drawList(rig, unit)) if (c.kind === "draw") drawn.set(c.piece, c.positions);
      for (const s of f.slots) {
        const p = data.pieces.findIndex((x) => x.name === s.slot);
        const look = rig.lookOf(p) ? (rig.looks[p] ?? null) : null;
        if (look !== s.att) {
          issues.push(`${at} ${s.slot} shows ${look}, Spine ${s.att}`);
          continue;
        }
        const c = rig.pieceColor(p);
        if (s.color.some((w, k) => Math.abs(w - (c[k] ?? 0)) > 1e-4))
          issues.push(`${at} ${s.slot} colour`);
        const dark = rig.pieceDark(p);
        if (!dark !== !s.dark || s.dark?.some((w, k) => Math.abs(w - (dark?.[k] ?? 0)) > 1e-4))
          issues.push(`${at} ${s.slot} dark tint`);
        if (!s.v) continue;
        const v = drawn.get(p);
        // Nearly see-through pieces are not drawn.
        if (!v) {
          if (c[3] > 0.002) issues.push(`${at} ${s.slot} not drawn`);
          continue;
        }
        if (v.length !== s.v.length) {
          issues.push(`${at} ${s.slot} ${v.length / 2} vertices, Spine ${s.v.length / 2}`);
          continue;
        }
        const e = Math.max(...s.v.map((w, k) => Math.abs(w - (v[k] ?? 0))));
        if (e > 1e-3) issues.push(`${at} ${s.slot} vertices off ${e.toExponential(2)} px`);
      }
    }
  }
  return issues;
}

describe.skipIf(!existsSync(stored))("Spine 3.8 samples match Spine's runtime", () => {
  const oracle = existsSync(stored)
    ? (JSON.parse(gunzipSync(readFileSync(stored)).toString("utf8")) as Oracle)
    : {};
  const list = existsSync(examples) ? samples() : [];

  it("has numbers for all 21 samples", () => {
    expect(list.map((s) => s.name)).toEqual(Object.keys(oracle).sort());
    expect(list).toHaveLength(21);
  });

  for (const s of list) {
    it(s.name, () => {
      const json = JSON.parse(readFileSync(s.file, "utf8"));
      expect(isSpine3(json)).toBe(true);
      const moves = Object.keys(json.animations ?? {});
      expect(fromSpineJson(json).clipNames).toEqual(moves);
      expect(differences(s.file, s.name, oracle[s.name] ?? {})).toEqual([]);
    });
  }
});
