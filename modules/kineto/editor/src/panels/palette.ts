import { button, el } from '../core/dom';
import type { App, Axes, Tool } from '../model/app';
import { icon } from './icons';

export const TOOLS: [Tool, string, string][] = [
  ['pose', 'Pose', 'V'], ['rotate', 'Rotate', 'R'], ['translate', 'Translate', 'T'], ['scale', 'Scale', 'S'], ['shear', 'Shear', 'H'],
];
const AXES: [Axes, string, string][] = [['local', 'L', 'Local'], ['parent', 'P', 'Parent'], ['world', 'W', 'World']];

const TIPS: Record<Tool, string> = {
  pose: 'select; drag rotates bones, moves IK targets',
  rotate: 'drag anywhere to rotate the selected bone; Shift snaps 15°',
  translate: 'drag to move; Shift locks to an axis',
  scale: 'drag away from the joint; Shift scales both axes',
  shear: 'drag around the joint to shear Y',
};

/** Vertical tool palette: transform tools and the axes Shift-constrained moves use. */
export function mountPalette(root: HTMLElement, app: App) {
  const render = () => {
    root.replaceChildren(
      ...TOOLS.map(([t, label, key]) => button(icon(t), () => { app.tool = t; app.emit('tool'); },
        { on: app.tool === t, cls: 'tool', title: `${label} (${key}): ${TIPS[t]}` })),
      el('div', { class: 'pal-sep' }),
      el('div', { class: 'pal-label' }, 'Axes'),
      ...AXES.map(([a, short, label]) => button(short, () => { app.axes = a; app.emit('tool'); },
        { on: app.axes === a, cls: 'tool axis', title: `${label} axes` })),
    );
  };
  app.on('tool', render);
  render();
}
