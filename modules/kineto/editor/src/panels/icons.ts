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
