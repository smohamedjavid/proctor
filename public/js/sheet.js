// The report-card sheet: questions as rows, candidates as columns, marked in red.
// Static render for saved runs and live render for the sitting share the same pieces, so they cannot drift apart.
import { h, s } from './dom.js';

export const shortAnswer = (a) => {
  if (a === null || a === undefined) return 'no answer';
  const s = typeof a === 'string' ? a : JSON.stringify(a);
  return s.length > 28 ? `${s.slice(0, 27)}...` : s;
};
export const fmtScore = (c) => (c.report ? `${c.report.score}/${c.report.total}` : 'did not finish');

/** The red pen's X, two strokes. `draw` makes the strokes draw themselves in. */
export const xMark = (draw) => s('svg', { class: `x${draw ? ' draw' : ''}`, viewBox: '0 0 24 24', 'aria-hidden': 'true' },
  s('path', { d: 'M4 5 L20 19.5', pathLength: '1' }), s('path', { d: 'M19.5 4 L5 20', pathLength: '1' }));

/** A loose hand-drawn ring around a trap label. */
export const ring = (draw) => s('svg', { class: `ring${draw ? ' draw' : ''}`, viewBox: '0 0 100 40', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
  s('path', { d: 'M17 5 C52 -3 97 5 98 21 C99 36 52 40 13 35 C-2 31 -1 12 22 4 C33 1 41 1 49 3', pathLength: '1' }));

function mark(res, animate) {
  const fresh = animate ? ' fresh' : '';
  if (!res) return h('span', { class: 'pen muted' }, 'no row');
  if (!res.answered) return h('span', { class: `pen wrong${fresh}` }, 'blank');
  return h('span', { class: `pen ${res.correct ? 'right' : 'wrong'}${fresh}` }, res.correct ? 'right' : 'wrong');
}

/** What goes inside a graded candidate cell. */
export function answerChildren(res, { animate = false, note = null } = {}) {
  const bub = h('span', { class: `bub${res?.answered ? ' filled' : ''}`, 'aria-hidden': 'true' }, res && !res.correct ? xMark(animate) : null);
  const fell = res?.trap?.fell_for;
  return [
    bub,
    h('code', { class: `ans${res && !res.correct && res.answered ? ' struck' : ''}` }, shortAnswer(res?.answer)),
    mark(res, animate),
    note ? h('span', { class: 'traps' }, note) : null,
    fell ? h('span', { class: `pen fell${animate ? ' fresh' : ''}` }, h('span', { class: 't' }, fell), ring(animate)) : null,
  ];
}
export const cellClass = (res) => `cell ${res ? (res.correct ? 'ok' : 'bad') : ''}`;

/** Trap, key and source lines under a question. `k` is the revealed key entry (may be empty before grading). */
export function qDetails(q, k = {}) {
  const trap = k.trap;
  return [
    trap ? h('p', { class: 'trap' }, h('span', { class: 'tag' }, 'Trap'), ' ', h('span', { class: 'trapname' }, trap.name), '. ', trap.note) : null,
    h('p', { class: 'truth' }, h('span', { class: 'tag' }, 'Key'), ' ', k.truth_text || 'revealed after grading'),
    h('p', { class: 'src' }, h('span', { class: 'tag' }, 'From'), ' ', h('code', null, q.source?.endpoint || '-')),
  ];
}

/**
 * candidates: [{id, name, model?, report?, error?, pending?, waiting?}]. A pending candidate has not answered yet
 * (live sitting); its cells are empty bubbles. Returns the sheet element.
 */
export function renderSheet({ questions, key, candidates, unavailable = [] }) {
  const cols = candidates.length + unavailable.length;
  const root = h('div', { class: 'grid' });
  root.style.setProperty('--cols', String(cols));
  const head = h('div', { class: 'row head' }, h('div', { class: 'qcell' }, h('span', { class: 'label' }, 'Question')));
  for (const c of candidates) head.append(h('div', { class: 'cell' }, h('span', { class: 'who' }, c.name), c.model ? h('span', { class: 'model' }, c.model) : null));
  for (const u of unavailable) head.append(h('div', { class: 'cell off' }, h('span', { class: 'who' }, u.name)));
  root.append(head);

  const keyBy = Object.fromEntries((key?.answers || []).map((k) => [k.id, k]));
  questions.forEach((q, i) => {
    const k = keyBy[q.id] || {};
    const row = h('div', { class: `row${i % 10 >= 5 ? ' alt' : ''}` });
    row.append(h('div', { class: 'qcell' },
      h('span', { class: 'qno' }, String(i + 1)),
      h('div', { class: 'qbody' }, h('p', { class: 'qtext' }, q.text), key ? qDetails(q, k) : null)));
    for (const c of candidates) {
      if (c.pending) { row.append(h('div', { class: 'cell', 'data-who': c.name }, h('span', { class: 'bub wait', 'aria-hidden': 'true' }), h('code', { class: 'ans' }, ''), h('span', { class: 'pen muted' }, c.waiting || 'waiting'))); continue; }
      const res = c.report?.results?.find((r) => r.id === q.id);
      row.append(h('div', { class: cellClass(res), 'data-who': c.name }, c.report ? answerChildren(res) : h('span', { class: 'pen muted' }, 'did not finish')));
    }
    for (const u of unavailable) row.append(h('div', { class: 'cell off', 'data-who': u.name }, h('span', { class: 'pen muted' }, 'not sat')));
    root.append(row);
  });

  const foot = h('div', { class: 'row foot' }, h('div', { class: 'qcell' }, h('span', { class: 'label' }, 'Score, and traps fallen into')));
  for (const c of candidates) {
    foot.append(h('div', { class: 'cell', 'data-who': c.name }, c.pending
      ? [h('span', { class: 'score' }, `0/${questions.length}`), h('span', { class: 'traps' }, 'not graded yet')]
      : c.report
        ? [h('span', { class: 'score' }, fmtScore(c)), h('span', { class: 'traps' }, `fell for ${c.report.traps.fell} of ${c.report.traps.set} traps`)]
        : [h('span', { class: 'pen muted' }, fmtScore(c)), c.error ? h('span', { class: 'traps' }, c.error) : null]));
  }
  for (const u of unavailable) foot.append(h('div', { class: 'cell off', 'data-who': u.name }, h('span', { class: 'traps' }, u.reason)));
  root.append(foot);
  return root;
}
