/**
 * Types for `virtual:mosim`. Add `"types": ["@mosim/runtime/client"]` to the game's tsconfig
 * (or `/// <reference types="@mosim/runtime/client" />`).
 */
declare module "virtual:mosim" {
  const content: import("./core/content").Content;
  export default content;
}
