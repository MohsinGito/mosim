/** A path as a shell (or an agent CLI) reads it when typed: escaped like a terminal's drop. */
export function shellPath(
  path: string,
  windows = globalThis.window?.mosim?.platform === "win32",
): string {
  if (windows) return /[\s&()^%!"]/.test(path) ? `"${path}"` : path;
  return path.replace(/[^\w\-.,:/@+=~%]/g, "\\$&");
}
