/** Viewport toggles (View menu). */
export interface DebugFlags {
  bones: boolean;
  names: boolean;
  regions: boolean;
  hull: boolean;
  triangles: boolean;
  bounds: boolean;
  paths: boolean;
  clipping: boolean;
  points: boolean;
  constraints: boolean;
  physics: boolean;
  onion: boolean;
  trails: boolean;
  grid: boolean;
  checker: boolean;
}

export const DEBUG_LABELS: [keyof DebugFlags, string, string?][] = [
  ['bones', 'Bones', 'B'], ['names', 'Bone names'], ['regions', 'Region outlines'], ['hull', 'Mesh hull'],
  ['triangles', 'Mesh triangles'], ['bounds', 'Bounding boxes'], ['paths', 'Paths'], ['clipping', 'Clipping'],
  ['points', 'Points'], ['constraints', 'IK / constraint gizmos'], ['physics', 'Physics'],
  ['onion', 'Onion skin', 'O'], ['trails', 'Trails'], ['grid', 'Grid + ground'], ['checker', 'Checker background'],
];

export function defaultDebug(): DebugFlags {
  return {
    bones: true, names: false, regions: false, hull: false, triangles: false, bounds: false, paths: false,
    clipping: true, points: false, constraints: true, physics: false, onion: false, trails: false, grid: true,
    checker: false,
  };
}
