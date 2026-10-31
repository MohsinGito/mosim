// Game-neutral save helpers. Game rules (summary, losses, unlock) live in the game's adapter.
export function diff(a: unknown, b: unknown, path = ''): string[] {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  const obj = (x: unknown) => x !== null && typeof x === 'object' && !Array.isArray(x);
  if (obj(a) && obj(b)) {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
    return [...keys].flatMap((k) => diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k));
  }
  const show = (x: unknown) => (x === undefined ? '(none)' : JSON.stringify(x).slice(0, 160));
  return [`  ${path}: ${show(a)} -> ${show(b)}`];
}

export function setPath(d: object, path: string, raw: string): void {
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = raw; }
  const parts = path.split('.');
  let at = d as Record<string, unknown>;
  for (const p of parts.slice(0, -1)) at = (at[p] ??= {}) as Record<string, unknown>;
  at[parts.at(-1)!] = value;
}
