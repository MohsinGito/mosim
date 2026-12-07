// What a game's `.mosim/types/*.d.ts` declare (the Vite plugin writes them), with narrow ids. The runtime
// ships as source, so a game's `tsc` checks it with these in scope; `tsconfig.typed.json` does the same.
interface MosimConfigs {
  player: { speed: number };
}
interface MosimIds {
  currency: "coins";
  source: "daily";
  sink: "shop";
  curve: "xp";
  unlock: "store";
  tune: "rate";
  step: "first-win";
  level: "level-1";
}
interface MosimContent {
  actor: "hero";
  layout: "hud";
  scene: "forest";
  moment: "coin.pickup";
}
