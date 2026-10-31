export const COLORS = {
  bg: '#1a1c21', header: '#22252c', row1: '#1d2025', row2: '#1f2228', selRow: '#283a55', line: '#30343d',
  text: '#dfe3ea', dim: '#8d94a3', accent: '#4c9dff', selKey: '#ffc93c', playhead: '#ff5b5b',
};

type C = CanvasRenderingContext2D;

export function drawEmpty(c: C, msg: string) {
  c.fillStyle = COLORS.dim;
  c.font = '12px Inter, system-ui, sans-serif';
  c.textBaseline = 'middle';
  c.fillText(msg, 16, 24);
}

/** Frame ruler with major ticks labelled. */
export function drawRuler(c: C, W: number, H: number, ruler: number, left: number, fps: number, span: number,
  tx: (t: number) => number, pps: number) {
  const frames = Math.ceil(span * fps);
  const every = [1, 2, 5, 10, 15, 30, 60, 120].find((n) => (n / fps) * pps >= 36) ?? 240;
  c.font = '10px Inter, system-ui, sans-serif';
  c.textBaseline = 'alphabetic';
  c.fillStyle = COLORS.header;
  c.fillRect(left, 0, W - left, ruler);
  for (let f = 0; f <= frames; f++) {
    const x = Math.round(tx(f / fps)) + 0.5;
    if (x < left || x > W) continue;
    const major = f % every === 0;
    if (!major && (pps / fps) < 4) continue;
    c.strokeStyle = major ? '#343944' : '#25292f';
    c.beginPath(); c.moveTo(x, major ? 6 : 15); c.lineTo(x, H); c.stroke();
    if (major) { c.fillStyle = COLORS.dim; c.fillText(String(f), x + 3, 12); }
  }
}

export function drawPlayhead(c: C, px: number, H: number, frame: number) {
  const x = Math.round(px) + 0.5;
  c.strokeStyle = COLORS.playhead;
  c.lineWidth = 1.5;
  c.beginPath(); c.moveTo(x, 0); c.lineTo(x, H); c.stroke();
  c.lineWidth = 1;
  c.fillStyle = COLORS.playhead;
  c.beginPath(); c.roundRect(x - 13, 2, 26, 15, 3); c.fill();
  c.fillStyle = '#fff';
  c.font = '600 10px Inter, system-ui, sans-serif';
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillText(String(frame), x, 10);
  c.textAlign = 'left';
}

export function keyColor(kind: string) {
  if (kind.startsWith('rotate')) return '#57d38c';
  if (kind.startsWith('translate')) return '#4c9dff';
  if (kind.startsWith('scale')) return '#ff6b6b';
  if (kind.startsWith('shear')) return '#ffa94d';
  if (kind === 'attachment') return '#e8c547';
  if (kind === 'deform') return '#c084fc';
  if (kind === 'event') return '#ffffff';
  if (kind === 'rgba' || kind === 'rgb' || kind === 'alpha') return '#ff8fd0';
  return '#9ad0ff';
}
