/**
 * Characters in Three content: a `mesh` node that names a `character` shows a registered glTF
 * (`characters/<id>.character.json`) or a baked rig (doc 19). Kept apart from the other visuals
 * so only games that use characters carry the rig player.
 */
import { AnimationMixer, Group, LoopOnce, LoopRepeat } from "three";
import type { JsonObject } from "../core/json";
import { num, obj, str } from "../core/json";
import { rigHolder } from "./rig";
import type { WorldCtx } from "./world";
import { setCharacterHolder } from "./world";

/** Turns characters on for content built in this page. */
export function useCharacters(): void {
  setCharacterHolder(characterHolder);
}

const FORWARD: Record<string, number> = {
  "+z": 0,
  "-z": Math.PI,
  "+x": -Math.PI / 2,
  "-x": Math.PI / 2,
};

/**
 * A registered 3D character (`characters/<id>.character.json`): its glTF with the scale and
 * forward-axis fix, playing `node.clip` (default `idle`) on the runtime's clock. Clip events
 * (`{ time, moment }`) play their moment at the character.
 */
function characterHolder(ctx: WorldCtx, node: JsonObject): Group {
  const id = str(node.character) ?? "";
  const holder = new Group();
  holder.name = "character";
  const ch = ctx.runtime.content.characters[id];
  if (ch?.dim === "rig") return rigHolder(ctx, node, id, ch);
  const source = str(ch?.source);
  if (!ch || !source) {
    ctx.runtime.warn(`no character "${id}" (Use in game registers it)`);
    return holder;
  }
  const clipName = str(node.clip) ?? "idle";
  const clips = (Array.isArray(ch.clips) ? ch.clips : []).map(obj).filter((c) => c !== undefined);
  const clip = clips.find((c) => str(c.name) === clipName);
  void ctx.assets.gltf(source).then((gltf) => {
    if (!gltf) return;
    const model = gltf.scene;
    model.scale.setScalar(num(ch.scale) ?? 1);
    model.rotation.y = FORWARD[str(ch.forward) ?? "+z"] ?? 0;
    holder.add(model);
    const anim = gltf.animations.find((a) => a.name === (str(clip?.from) ?? clipName));
    if (!anim) {
      if (clips.length > 0)
        ctx.runtime.warn(`character "${id}" has no clip "${clipName}" in ${source}`);
      return;
    }
    const mixer = new AnimationMixer(model);
    const action = mixer.clipAction(anim);
    action.setLoop(clip?.loop === false ? LoopOnce : LoopRepeat, Number.POSITIVE_INFINITY);
    action.clampWhenFinished = true;
    action.timeScale = num(clip?.speed) ?? 1;
    action.play();
    const events = (Array.isArray(clip?.events) ? clip.events : [])
      .map(obj)
      .filter((e) => e !== undefined);
    let last = 0;
    const off = ctx.loop.onTick((dt) => {
      if (!holder.parent) {
        off();
        return;
      }
      mixer.update(dt);
      const t = action.time;
      for (const e of events) {
        const at = num(e.time);
        const moment = str(e.moment);
        // Fires when the playhead crosses the event (also across a loop wrap).
        if (at !== undefined && moment && (last <= t ? at > last && at <= t : at > last || at <= t))
          ctx.moment?.(moment, holder);
      }
      last = t;
    });
  });
  return holder;
}
