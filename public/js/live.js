// The sitting, played out on the sheet: questions feed in row by row, the candidate's bubbles fill like pencil
// strokes, the red pen marks them, the score counts up, and the hash check runs. One orchestrated sequence.
import { h, $, clear } from './dom.js';
import { icon } from './icons.js';
import { renderSheet, answerChildren, cellClass, qDetails, shortAnswer } from './sheet.js';
import { canonicalJson, sha256Hex } from './canon.js';

const RM = matchMedia('(prefers-reduced-motion: reduce)');
const wait = (ms) => (RM.matches ? Promise.resolve() : new Promise((r) => setTimeout(r, ms)));
const glide = (el, block = 'center') => el.scrollIntoView({ block, behavior: RM.matches ? 'auto' : 'smooth' });
const STEPS = ['exam', 'answer', 'grade', 'hash'];

export const state = { busy: false };

function step(name, mode) {
  const li = document.querySelector(`#steps [data-s="${name}"]`);
  if (!li) return;
  li.classList.remove('active', 'done', 'fail');
  if (mode) li.classList.add(mode);
  const b = li.querySelector('.bub');
  b.classList.toggle('filling', mode === 'done');
  b.classList.toggle('filled', mode === 'done');
}
const resetSteps = () => STEPS.forEach((n) => step(n, null));
const say = (t) => { $('live-status').textContent = t; };

/** Letters resolve left to right out of random hex, then the true hash stays. */
async function resolveHash(el, text) {
  if (RM.matches) { el.textContent = text; return; }
  const hex = '0123456789abcdef';
  const frames = 18;
  for (let f = 1; f <= frames; f++) {
    const keep = Math.floor((text.length * f) / frames);
    el.textContent = text.slice(0, keep) + Array.from({ length: text.length - keep }, () => hex[Math.floor(Math.random() * 16)]).join('');
    await wait(45);
  }
  el.textContent = text;
}

async function countUp(el, to, total) {
  for (let n = 0; n <= to; n++) { el.textContent = `${n}/${total}`; if (n < to) await wait(120); }
}

/**
 * run:
 *   name, sub       column heading and its small line
 *   getExam()       -> exam {exam_id, key_hash, questions, seal?}
 *   answer(exam)    -> {answers, errors}
 *   grade(exam, answers) -> {report, key}
 *   waiting         text in a cell before the answer arrives
 * Resolves when the sheet is finished; rejects with the error to show.
 */
export async function sitLive({ name, sub, waiting = 'waiting', getExam, answer, grade, note }) {
  if (state.busy) return;
  state.busy = true;
  document.body.classList.add('sitting');
  const sheetEl = $('sheet');
  try {
    $('bench').hidden = false; resetSteps();
    for (const id of ['h-pub', 'h-got']) $(id).textContent = '';
    $('h-verdict').textContent = ''; $('h-verdict').className = 'verdict';
    $('cards-h').textContent = 'Sitting now';
    $('restore').hidden = true; $('sheet-note').textContent = '';
    clear(sheetEl); sheetEl.classList.add('waiting');
    $('cards-meta').textContent = 'Writing an exam from live CoinGecko and Solana data...';
    glide($('cards'), 'start');
    step('exam', 'active'); say('Writing an exam from live data.');
    const exam = await getExam();
    step('exam', 'done');
    sheetEl.classList.remove('waiting');
    $('cards-meta').textContent = `Exam ${exam.exam_id}, ${exam.questions.length} questions. ${name} sees only each question's text and answer format.`;
    $('h-pub').textContent = exam.key_hash; $('h-pub').classList.remove('typed'); void $('h-pub').offsetWidth; $('h-pub').classList.add('typed');
    say(`Exam ${exam.exam_id} written. Key hash published before ${name} answers.`);

    const root = renderSheet({ questions: exam.questions, key: null, candidates: [{ id: 'live', name, model: sub, pending: true, waiting }] });
    root.classList.add('seq');
    sheetEl.append(root);
    const head = root.querySelector('.row.head'); head.classList.add('in');
    const rows = [...root.querySelectorAll('.row:not(.head):not(.foot)')];
    const foot = root.querySelector('.row.foot');
    step('answer', 'active'); say(`${name} is answering.`);
    const answering = answer(exam);
    answering.catch(() => {});
    for (const r of rows) { r.classList.add('in'); glide(r, 'nearest'); await wait(120); }
    foot.classList.add('in');
    const out = await answering;
    const answers = out.answers || {}, errors = out.errors || {};

    // grade while the bubbles fill
    const grading = grade(exam, answers);
    grading.catch(() => {});
    for (let i = 0; i < rows.length; i++) {
      const q = exam.questions[i];
      const cell = rows[i].querySelector('.cell');
      const has = Object.hasOwn(answers, q.id) && answers[q.id] !== null;
      const b = cell.querySelector('.bub'); b.classList.remove('wait');
      if (has) { b.classList.add('filled', 'filling'); cell.querySelector('.ans').textContent = shortAnswer(answers[q.id]); cell.querySelector('.ans').classList.add('typed'); }
      cell.querySelector('.pen').textContent = has ? 'answered' : (errors[q.id]?.message ? 'no answer' : 'no answer');
      glide(rows[i]);
      await wait(has ? 230 : 120);
    }
    step('answer', 'done');
    const g = await grading;
    step('grade', 'active'); say('Grading against the sealed key.');
    const keyBy = Object.fromEntries(g.key.answers.map((k) => [k.id, k]));
    for (let i = 0; i < rows.length; i++) {
      const q = exam.questions[i];
      const res = g.report.results.find((r) => r.id === q.id);
      const cell = rows[i].querySelector('.cell');
      cell.className = cellClass(res);
      const err = errors[q.id];
      cell.replaceChildren(...answerChildren(res, { animate: true, note: err ? err.message : null }).filter(Boolean));
      const body = rows[i].querySelector('.qbody');
      const det = h('div', { class: 'det' }, h('div', { class: 'det-in' }, qDetails(q, keyBy[q.id])));
      body.append(det);
      requestAnimationFrame(() => requestAnimationFrame(() => det.classList.add('open')));
      glide(rows[i]);
      await wait(res.correct ? 300 : 620);
    }
    const sc = foot.querySelector('.score');
    foot.querySelector('.traps').textContent = `fell for ${g.report.traps.fell} of ${g.report.traps.set} traps`;
    glide(foot);
    await countUp(sc, g.report.score, g.report.total);
    sc.classList.add('stamp');
    step('grade', 'done');
    say(`${name} scored ${g.report.score} of ${g.report.total} and fell for ${g.report.traps.fell} of ${g.report.traps.set} traps.`);

    // the hash check
    step('hash', 'active');
    glide($('bench'), 'start');
    await wait(300);
    const got = await sha256Hex(canonicalJson(g.key));
    await resolveHash($('h-got'), got);
    const ok = got === exam.key_hash;
    const v = $('h-verdict');
    v.className = `verdict ${ok ? 'right' : 'wrong'}`;
    v.replaceChildren(...[ok ? icon('check') : null, ok ? 'Match. The revealed key is the key that was hashed before anyone answered.' : 'No match. The revealed key is not the key that was hashed.'].filter(Boolean));
    step('hash', ok ? 'done' : 'fail');
    say(ok ? 'Hash check: match.' : 'Hash check: no match.');
    $('cards-h').textContent = 'Report card, sat just now';
    $('cards-meta').textContent = `Exam ${exam.exam_id}, written ${new Date(exam.generated_at).toLocaleTimeString('en-GB', { timeZone: 'UTC' })} UTC from live data. ${note || ''}`.trim();
    $('restore').hidden = false;
    return g;
  } catch (e) {
    sheetEl.classList.remove('waiting');
    for (const n of STEPS) { const li = document.querySelector(`#steps [data-s="${n}"]`); if (li.classList.contains('active')) step(n, 'fail'); }
    throw e;
  } finally {
    state.busy = false;
    document.body.classList.remove('sitting');
  }
}
