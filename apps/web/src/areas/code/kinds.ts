/** How the Code area shows a file that isn't text. */
export type PreviewKind = "image" | "video" | "audio" | "model" | "font";

const KINDS: Record<string, PreviewKind> = {
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  bmp: "image",
  ico: "image",
  svg: "image",
  mp4: "video",
  webm: "video",
  mov: "video",
  m4v: "video",
  ogv: "video",
  mp3: "audio",
  wav: "audio",
  ogg: "audio",
  oga: "audio",
  m4a: "audio",
  aac: "audio",
  flac: "audio",
  opus: "audio",
  weba: "audio",
  glb: "model",
  gltf: "model",
  ttf: "font",
  otf: "font",
  woff: "font",
  woff2: "font",
};

/** The viewer for `path`, or `null` to open it as text. */
export function previewKind(path: string): PreviewKind | null {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return KINDS[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** Files that are text too, so they can also open in the editor (an SVG's code). */
export function alsoText(path: string): boolean {
  return /\.(svg|gltf)$/i.test(path);
}
