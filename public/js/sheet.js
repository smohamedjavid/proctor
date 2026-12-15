// The report-card sheet: questions as rows, candidates as columns, marked in red.
import { h } from './dom.js';

export const shortAnswer = (a) => {
  if (a === null || a === undefined) return 'no answer';
  const s = typeof a === 'string' ? a : JSON.stringify(a);
  return s.length > 28 ? `${s.slice(0, 27)}...` : s;
};
export const fmtScore = (c) => (c.report ? `${c.report.score}/${c.report.total}` : 'did not finish');

function mark(res) {
  if (!res) return h('span', { class: 'pen muted' }, 'no row');
  if (!res.answered) return h('span', { class: 'pen wrong' }, 'blank');
  return h('span', { class: `pen ${res.correct ? 'right' : 'wrong'}` }, res.correct ? 'right' : 'wrong');
}

/** run: a saved run or a live grading result shaped the same way. Returns the sheet element. */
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
    const trap = k.trap;
    row.append(h('div', { class: 'qcell' },
      h('span', { class: 'qno' }, String(i + 1)),
      h('div', { class: 'qbody' },
        h('p', { class: 'qtext' }, q.text),
        trap ? h('p', { class: 'trap' }, h('span', { class: 'tag' }, 'Trap'), ' ', h('span', { class: 'trapname' }, trap.name), '. ', trap.note) : null,
        h('p', { class: 'truth' }, h('span', { class: 'tag' }, 'Key'), ' ', k.truth_text || 'revealed after grading'),
        h('p', { class: 'src' }, h('span', { class: 'tag' }, 'From'), ' ', h('code', null, q.source?.endpoint || '-')))));
    for (const c of candidates) {
      const res = c.report?.results?.find((r) => r.id === q.id);
      const fell = res?.trap?.fell_for;
      row.append(h('div', { class: `cell ${res ? (res.correct ? 'ok' : 'bad') : ''}`, 'data-who': c.name },
        c.report ? [h('span', { class: `bub${res?.answered ? ' filled' : ''}`, 'aria-hidden': 'true' }), h('code', { class: `ans${res && !res.correct ? ' struck' : ''}` }, shortAnswer(res?.answer)), mark(res), fell ? h('span', { class: 'pen fell' }, fell) : null]
          : h('span', { class: 'pen muted' }, 'did not finish')));
    }
    for (const u of unavailable) row.append(h('div', { class: 'cell off', 'data-who': u.name }, h('span', { class: 'pen muted' }, 'not sat')));
    root.append(row);
  });

  const foot = h('div', { class: 'row foot' }, h('div', { class: 'qcell' }, h('span', { class: 'label' }, 'Score, and traps fallen into')));
  for (const c of candidates) {
    foot.append(h('div', { class: 'cell', 'data-who': c.name }, c.report
      ? [h('span', { class: 'score' }, fmtScore(c)), h('span', { class: 'traps' }, `fell for ${c.report.traps.fell} of ${c.report.traps.set} traps`)]
      : [h('span', { class: 'pen muted' }, fmtScore(c)), c.error ? h('span', { class: 'traps' }, c.error) : null]));
  }
  for (const u of unavailable) foot.append(h('div', { class: 'cell off', 'data-who': u.name }, h('span', { class: 'traps' }, u.reason)));
  root.append(foot);
  return root;
}
