import { h, $, clear } from './dom.js';
import { renderSheet } from './sheet.js';
import { canonicalJson, sha256Hex } from './canon.js';

const when = (iso) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }) + ' UTC';

async function getJson(url, init) {
  const r = await fetch(url, init);
  let body = null;
  try { body = await r.json(); } catch { /* not json */ }
  if (!r.ok) throw new Error(body?.message || `${r.status} from ${url}`);
  return body;
}

// ---- the title block of the form: exam id, date, graded totals
function showHero(run) {
  const id = $('hero-id');
  clear(id).setAttribute('aria-label', run.exam.exam_id);
  for (const ch of run.exam.exam_id) id.append(h('b', { 'aria-hidden': 'true' }, ch));
  $('hero-when').textContent = when(run.exam.generated_at);
  $('hero-fields').hidden = false;
  const totals = run.candidates.filter((c) => c.report);
  clear($('hero-total')).append(...totals.map((c) => h('p', { class: 'tot' },
    h('span', { class: 'who' }, c.name),
    h('span', { class: 'big' }, String(c.report.score), h('small', null, `/${c.report.total}`)),
    h('span', { class: 'traps' }, `fell for ${c.report.traps.fell} of ${c.report.traps.set} traps`))));
  $('hero-total').hidden = totals.length === 0;
}

// ---- the latest run
async function showLatest() {
  let run;
  try { run = await getJson('data/latest.json'); } catch {
    $('cards-meta').textContent = 'No run has been saved yet. Run npm run sit, or sit the exam below.';
    return;
  }
  $('cards-meta').textContent = `Exam ${run.exam.exam_id}, written ${when(run.exam.generated_at)} from live CoinGecko and Solana data. ${run.exam.questions.length} questions.`;
  showHero(run);
  clear($('sheet')).append(renderSheet({ questions: run.exam.questions, key: run.key, candidates: run.candidates, unavailable: run.unavailable }));
  const skipped = run.skipped?.length ? ` ${run.skipped.length} question${run.skipped.length > 1 ? 's' : ''} could not be built from live data and ${run.skipped.length > 1 ? 'were' : 'was'} left out: ${run.skipped.map((s) => s.id).join(', ')}.` : '';
  $('sheet-note').textContent = `Candidates saw only each question's text and answer format. The lookup bot is a naive baseline written for this exam.${skipped}`;
  $('key-hash').textContent = run.exam.key_hash;
  $('key-json').textContent = JSON.stringify(run.key, null, 1);
  $('verify').addEventListener('click', async () => {
    const out = $('verify-out');
    const got = await sha256Hex(canonicalJson(run.key));
    out.textContent = got === run.exam.key_hash ? `Match. sha256 of the revealed key is ${got.slice(0, 16)}..., the published hash.` : 'No match. The key shown is not the key that was hashed.';
    out.className = `verdict ${got === run.exam.key_hash ? 'right' : 'wrong'}`;
  });
}

async function showHistory() {
  let idx;
  try { idx = await getJson('data/runs/index.json'); } catch { return; }
  if (!Array.isArray(idx) || idx.length < 2) return;
  const list = clear($('history-list'));
  for (const e of idx.slice(0, 14)) {
    list.append(h('li', null, h('span', { class: 'when' }, when(e.run_at)), ' ', h('code', null, e.exam_id), ' ',
      Object.entries(e.scores).map(([id, s]) => h('span', { class: 'hs' }, `${id} ${s}`))));
  }
  $('history').hidden = false;
}

// ---- sit the exam yourself
let sealed = null;
function showCurl() {
  const origin = location.origin === 'null' ? 'https://YOUR-HOST' : location.origin;
  for (const id of ['curl-get', 'curl-post']) $(id).textContent = $(id).textContent.replaceAll('ORIGIN', origin);
}

async function fetchExam() {
  const status = $('exam-status');
  status.textContent = 'Writing an exam from live data...';
  $('my-card').hidden = true;
  try {
    const exam = await getJson('api/exam');
    sealed = exam;
    status.textContent = `Exam ${exam.exam_id}. Key hash ${exam.key_hash.slice(0, 16)}... Seal good for 30 minutes.`;
    const ol = clear($('exam-questions'));
    for (const q of exam.questions) ol.append(h('li', { value: Number(q.id.slice(1)) }, q.text, h('span', { class: 'fmt' }, `${q.id}: ${q.answer_format}`)));
    $('answers').value = JSON.stringify(Object.fromEntries(exam.questions.map((q) => [q.id, null])), null, 1);
    $('grade-form').hidden = false;
  } catch (e) { status.textContent = `Could not get an exam: ${e.message}`; }
}

async function grade(ev) {
  ev.preventDefault();
  const status = $('grade-status');
  let answers;
  try { answers = JSON.parse($('answers').value); } catch { status.textContent = 'That is not valid JSON.'; return; }
  status.textContent = 'Grading...';
  try {
    const out = await getJson('api/grade', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seal: sealed.seal, answers }) });
    const check = (await sha256Hex(canonicalJson(out.key))) === sealed.key_hash;
    status.textContent = check ? `Scored ${out.report.score} of ${out.report.total}. The revealed key hashes to the hash you were given.` : 'Scored, but the revealed key does not match the published hash.';
    const card = clear($('my-card'));
    card.hidden = false;
    card.append(renderSheet({ questions: sealed.questions, key: out.key, candidates: [{ id: 'you', name: 'Your agent', report: out.report }] }));
  } catch (e) { status.textContent = `Could not grade: ${e.message}`; }
}

showCurl();
showLatest();
showHistory();
$('fetch-exam').addEventListener('click', fetchExam);
$('grade-form').addEventListener('submit', grade);
