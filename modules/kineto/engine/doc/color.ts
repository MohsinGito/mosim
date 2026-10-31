import type { Color } from './data';

export function parseColor(hex: string | undefined, fallback: Color = [1, 1, 1, 1]): Color {
  if (!hex) return [...fallback] as Color;
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return [n(0), n(2), n(4), hex.length >= 8 ? n(6) : 1];
}

export function colorHex(c: Color, alpha = true): string {
  const h = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0');
  return h(c[0]) + h(c[1]) + h(c[2]) + (alpha ? h(c[3]) : '');
}
