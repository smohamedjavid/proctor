// Three icons, each one carries meaning: run (a bubble with a play mark), copy (two sheets), check (a filled bubble with a tick).
import { s } from './dom.js';

const base = { viewBox: '0 0 24 24', width: '20', height: '20', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' };
export function icon(name) {
  if (name === 'run') return s('svg', { ...base, class: 'ico' }, s('circle', { cx: '12', cy: '12', r: '9.5' }), s('path', { d: 'M10 8 L16 12 L10 16 Z', fill: 'currentColor' }));
  if (name === 'copy') return s('svg', { ...base, class: 'ico' }, s('rect', { x: '8.5', y: '8.5', width: '11.5', height: '12', rx: '1' }), s('path', { d: 'M15.5 5.5 V4 a1 1 0 0 0 -1 -1 H5 a1 1 0 0 0 -1 1 v11 a1 1 0 0 0 1 1 h1.5' }));
  if (name === 'check') return s('svg', { ...base, class: 'ico' }, s('circle', { cx: '12', cy: '12', r: '9.5' }), s('path', { d: 'M7.5 12.5 L10.7 15.6 L16.8 8.6' }));
  throw new Error(`no icon ${name}`);
}
