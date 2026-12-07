/** The link's view of `.mosim/project.json`, from `mosimLink()` (`src/vite/link.ts`). */
declare module "virtual:mosim-link" {
  const info: { assets: { images: string; audio: string; models: string } };
  export default info;
}
