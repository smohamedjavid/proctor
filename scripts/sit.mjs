// npm run sit: build an exam, sit every available candidate, grade, write public/data/runs/<iso>.json and latest.json.
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';

if (!process.env.PROCTOR_SECRET) process.env.PROCTOR_SECRET = randomBytes(16).toString('hex'); // in-process only
const { generateExam, sealedExam } = await import('../lib/exam.js');
const { openSeal } = await import('../lib/seal.js');
const { gradeAnswers } = await import('../lib/grade.js');
const { allCandidates } = await import('../lib/candidates/index.js');

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'data');

/** The whole run, as a plain object. Exported for tests. */
export async function sit({ candidates = allCandidates(), generate = generateExam, log = console.log } = {}) {
  const built = await generate();
  const sealed = sealedExam(built);
  const exam = { exam_id: sealed.exam_id, generated_at: sealed.generated_at, key_hash: sealed.key_hash, instructions: sealed.instructions, questions: sealed.questions };
  log(`exam ${exam.exam_id}: ${exam.questions.length} questions, key_hash ${exam.key_hash.slice(0, 12)}...${built.skipped.length ? ` (skipped ${built.skipped.map((s) => s.id).join(', ')})` : ''}`);
  const opened = openSeal(sealed.seal);
  if (opened.error) throw new Error(`seal round trip failed: ${opened.error}`);
  const sat = [], unavailable = [];
  for (const c of candidates) {
    const av = c.available();
    if (!av.ok) { unavailable.push({ id: c.id, name: c.name, reason: av.reason }); log(`- ${c.name}: skipped (${av.reason})`); continue; }
    const t0 = Date.now();
    const base = { id: c.id, name: c.name, description: c.description, ...(c.model ? { model: c.model } : {}) };
    try {
      const out = await c.run({ exam });
      const report = gradeAnswers(opened.key, out.answers);
      sat.push({ ...base, answers: out.answers, report, meta: { ...out.meta, duration_ms: Date.now() - t0 } });
      log(`- ${c.name}: ${report.score}/${report.total}, fell for ${report.traps.fell}/${report.traps.set} traps`);
    } catch (e) {
      sat.push({ ...base, error: String(e.message || e).slice(0, 300), meta: { duration_ms: Date.now() - t0 } });
      log(`- ${c.name}: did not finish (${e.message})`);
    }
  }
  return { run_at: new Date().toISOString(), exam, skipped: built.skipped, key: opened.key, candidates: sat, unavailable };
}

export async function writeRun(run, dir = DATA) {
  const runs = path.join(dir, 'runs');
  await mkdir(runs, { recursive: true });
  const file = `${run.run_at.replace(/[:.]/g, '-')}.json`;
  const text = `${JSON.stringify(run, null, 1)}\n`;
  await writeFile(path.join(runs, file), text);
  await writeFile(path.join(dir, 'latest.json'), text);
  const entries = [];
  for (const f of (await readdir(runs)).filter((n) => n.endsWith('.json') && n !== 'index.json')) {
    try {
      const r = JSON.parse(await readFile(path.join(runs, f), 'utf8'));
      entries.push({ file: f, run_at: r.run_at, exam_id: r.exam.exam_id, key_hash: r.exam.key_hash, scores: Object.fromEntries(r.candidates.map((c) => [c.id, c.report ? `${c.report.score}/${c.report.total}` : 'did not finish'])) });
    } catch { /* skip unreadable file */ }
  }
  entries.sort((a, b) => (a.run_at < b.run_at ? 1 : -1));
  await writeFile(path.join(runs, 'index.json'), `${JSON.stringify(entries.slice(0, 90), null, 1)}\n`);
  return file;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const run = await sit();
    console.log(`wrote public/data/runs/${await writeRun(run)} and latest.json`);
  } catch (e) {
    console.error(`sit failed: ${e.message}`);
    process.exit(1);
  }
}
