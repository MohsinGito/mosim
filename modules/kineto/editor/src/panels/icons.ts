const SVG_NS = 'http://www.w3.org/2000/svg';

const PATHS: Record<string, string> = {
  pose: 'M5 3l12 7-5 1.5L9.5 17z',
  rotate: 'M16 10a6 6 0 1 1-2-4.5M16 3v3.5h-3.5',
  translate: 'M10 2v16M2 10h16M10 2l-2.5 2.5M10 2l2.5 2.5M10 18l-2.5-2.5M10 18l2.5-2.5M2 10l2.5-2.5M2 10l2.5 2.5M18 10l-2.5-2.5M18 10l-2.5 2.5',
  scale: 'M3 17V9h8v8zM11 9l6-6M12 3h5v5',
  shear: 'M6 4h11l-3 12H3z',
  undo: 'M7 5L3 9l4 4M3 9h9a5 5 0 0 1 0 10H9',
  redo: 'M13 5l4 4-4 4M17 9H8a5 5 0 0 0 0 10h3',
  fit: 'M3 7V3h4M13 3h4v4M17 13v4h-4M7 17H3v-4',
  eye: 'M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5zM10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  save: 'M4 3h10l3 3v11H4zM7 3v4h6V3M7 17v-5h7v5',
  examples: 'M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z',
  play: 'M6 4l10 6-10 6z',
  pause: 'M6 4v12M14 4v12',
  start: 'M5 4v12M15 4l-8 6 8 6z',
  prevKey: 'M12 4l-6 6 6 6M15 7l-3 3 3 3',
  nextKey: 'M8 4l6 6-6 6M5 7l3 3-3 3',
  key: 'M10 3l7 7-7 7-7-7z',
  plus: 'M10 4v12M4 10h12',
  minus: 'M4 10h12',
  x: 'M5 5l10 10M15 5L5 15',
  trash: 'M4 6h12M8 6V4h4v2M6 6l1 11h6l1-11',
  copy: 'M7 7h9v9H7zM4 13V4h9',
  pencil: 'M13 3l4 4-9 9H4v-4z',
  reset: 'M4 10a6 6 0 1 0 2-4.5M4 3v3.5h3.5',
  bones: 'M5 15l10-10M5 15a2 2 0 1 1-2-2M15 5a2 2 0 1 1 2 2',
  ghost: 'M6 17V9a4 4 0 0 1 8 0v8l-2-1.5L10 17l-2-1.5zM8.5 9h.01M11.5 9h.01',
  sliders: 'M4 6h12M4 14h12M8 4v4M12 12v4',
  back: 'M12 4l-6 6 6 6',
  check: 'M4 10.5l4 4 8-9',
  loop: 'M4 9V8a3 3 0 0 1 3-3h9l-2.5-2.5M16 11v1a3 3 0 0 1-3 3H4l2.5 2.5',
};

/** Small line icon (20×20 viewbox, stroked with currentColor). */
export function icon(name: keyof typeof PATHS | string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 20 20');
  svg.setAttribute('class', 'icon');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', PATHS[name] ?? '');
  svg.append(p);
  return svg;
}
