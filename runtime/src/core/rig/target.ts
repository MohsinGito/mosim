/**
 * `mosim anim target <id> --vs <reference>` (doc 19, engine split): a character's numbers beside a
 * reference rig's, read from files only. Counts with where they come from, no grades.
 */

import { measureClip } from "./measure";
import type { RigData } from "./model";
import type { Character } from "./tool";

export interface RigNumbers {
  joints: number;
  pieces: number;
  meshes: number;
  /** Most joints any one mesh vertex listens to. */
  bonesPerVertex: number;
  /** Reaches (IK) in the rig, plus solver handles for our characters. */
  handles: number;
  follows: number;
  paths: number;
  dangles: number;
  moves: number;
  /** Per move: keys per second and joints it moves. */
  perMove: { name: string; seconds: number; keysPerSecond: number; jointsMoved: number }[];
}

/** Meshes and the most influences on a vertex, over every outfit's looks. */
function meshNumbers(rig: RigData): { meshes: number; bonesPerVertex: number } {
  let meshes = 0;
  let most = 0;
  for (const o of rig.outfits) {
    for (const looks of o.looks.values()) {
      for (const look of looks.values()) {
        if (look.type !== "mesh") continue;
        meshes++;
        const w = look.weights;
        if (!w) {
          most = Math.max(most, 1);
          continue;
        }
        for (let i = 0; i < w.length; ) {
          const n = w[i] ?? 0;
          most = Math.max(most, n);
          i += 1 + n * 4;
        }
      }
    }
  }
  return { meshes, bonesPerVertex: most };
}

function rigNumbers(rig: RigData, handles: number) {
  return {
    joints: rig.joints.length,
    pieces: rig.pieces.length,
    ...meshNumbers(rig),
    handles,
    follows: rig.follows.length,
    paths: rig.paths?.length ?? 0,
    dangles: rig.dangles.length,
  };
}

/**
 * Our character's built body. Its moves are measured as keyed by the Rust builder
 * (`rig::measure`), which adds `moves` and `perMove`.
 */
export function characterNumbers(c: Character): Omit<RigNumbers, "moves" | "perMove"> {
  const rig = c.built.rig;
  return rigNumbers(rig, rig.reaches.length + c.poser.handles.length);
}

/** A reference rig's numbers (imported Spine JSON), each move measured from its keys. */
export function referenceNumbers(rig: RigData): RigNumbers {
  const perMove = rig.clipNames.flatMap((name) => {
    const clip = rig.clip(name);
    if (!clip) return [];
    const x = measureClip(clip, rig.fps);
    return [
      {
        name,
        seconds: x.length,
        keysPerSecond: x.keysPerSecond,
        jointsMoved: x.jointsMoved,
      },
    ];
  });
  return { ...rigNumbers(rig, rig.reaches.length), moves: perMove.length, perMove };
}
