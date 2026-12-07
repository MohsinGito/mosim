/** Types `this.mosim` on every Phaser scene. */
import type { MosimScene } from "./plugin";

declare global {
  namespace Phaser {
    interface Scene {
      /** Mosim content in this scene (`@mosim/runtime/phaser`). */
      mosim: MosimScene;
    }
  }
}
