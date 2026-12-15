// Tiny element builder. Text goes in as text nodes, never as HTML.
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}
/** SVG element builder (same shape as h). */
export function s(tag, attrs, ...kids) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v === true ? '' : v);
  for (const kid of kids.flat()) if (kid) el.append(kid);
  return el;
}
export const $ = (id) => document.getElementById(id);
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
