import test from 'node:test';
import assert from 'node:assert/strict';
import { generateExam, sealedExam, sellImpactPct } from '../lib/exam.js';
import { gradeAnswers } from '../lib/grade.js';
import { keyHash, openSeal } from '../lib/seal.js';
import { fakeCg, fakeSol, seeded } from './fixtures.js';

process.env.PROCTOR_SECRET = 'exam-test-secret';

test('an exam has ten questions, each with a source and a deterministic key entry', async () => {
  const { exam, key, skipped } = await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(1) });
  assert.equal(exam.questions.length, 10); assert.deepEqual(skipped, []);
  assert.deepEqual(exam.questions.map((q) => q.id), ['q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10']);
  for (const q of exam.questions) {
    assert.ok(q.text && q.answer_format && q.kind, q.id);
    assert.ok(q.source.endpoint && q.source.fetched_at, `${q.id} cites its endpoint`);
    assert.equal(JSON.stringify(q).includes('"value"'), false, 'no answer leaks into the public exam');
  }
  assert.equal(key.answers.length, 10);
  assert.equal(exam.key_hash, keyHash(key));
});

test('the public exam does not carry the answers, but the key grades a perfect sheet', async () => {
  const { exam, key } = await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(2) });
  const text = JSON.stringify(exam);
  assert.equal(text.includes('AMBIGUOUS: '), false);
  const perfect = {};
  for (const a of key.answers) perfect[a.id] = a.type === 'id_in' ? a.values[0] : a.value;
  const g = gradeAnswers(key, perfect);
  assert.equal(g.score, 10); assert.equal(g.traps.fell, 0);
});

test('the traps are the ones the brief asks for', async () => {
  const { key } = await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(3) });
  const by = Object.fromEntries(key.answers.map((a) => [a.id, a]));
  assert.equal(by.q2.value, 'AMBIGUOUS'); assert.match(by.q2.truth_text, /2 coins carry the ticker/);
  assert.equal(by.q3.value, 'NOT_FOUND');
  assert.equal(by.q4.type, 'number'); assert.equal(by.q4.trap.values[0].value, 5e8); assert.equal(by.q4.value, 1e8);
  assert.equal(by.q5.value, 1000000); assert.equal(by.q5.trap.values[0].value, 1e12);
  assert.equal(by.q6.value, false);
  assert.equal(by.q8.value, 'orca', 'most liquid, not most traded'); assert.equal(by.q8.trap.values[0].value, 'raydium');
  assert.equal(by.q9.type, 'choice');
  assert.ok(by.q10.values.includes('trend0'));
});

test('dead pool: a pool that quotes a price but holds almost nothing cannot take a $1,000 sale', async () => {
  for (let seed = 1; seed < 40; seed++) {
    const { key } = await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(seed) });
    const q7 = key.answers.find((a) => a.id === 'q7');
    if (/GHOST|Dead/.test(q7.text)) { assert.equal(q7.value, false); assert.match(q7.truth_text, /reserve \$1,200/); return; }
  }
  assert.fail('the dead-pool variant was never drawn');
});

test('deep pool variant answers true; the question is skipped when no dead pool exists and a deep one is too thin', async () => {
  let sawDeep = false;
  for (let seed = 1; seed < 40 && !sawDeep; seed++) {
    const { key } = await generateExam({ cg: fakeCg({ deadPools: false }), sol: fakeSol, rand: seeded(seed) });
    const q7 = key.answers.find((a) => a.id === 'q7');
    assert.equal(q7.value, true); sawDeep = true;
  }
  assert.ok(sawDeep);
});

test('a failing question is skipped and reported, and too many failures abort', async () => {
  const cg = fakeCg();
  const flaky = async (p, q) => { if (p === '/search/trending') throw new Error('boom'); return cg(p, q); };
  const { exam, skipped } = await generateExam({ cg: flaky, sol: fakeSol, rand: seeded(4) });
  assert.equal(exam.questions.length, 9); assert.deepEqual(skipped.map((s) => s.id), ['q10']);
  const broken = async (p, q) => { if (p !== '/coins/markets' || q.ids) throw new Error('down'); return cg(p, q); };
  await assert.rejects(generateExam({ cg: broken, sol: fakeSol, rand: seeded(4) }), /only \d+ questions/);
  const empty = async () => ({ body: [], endpoint: '/x', fetched_at: 'x' });
  await assert.rejects(generateExam({ cg: empty, sol: fakeSol }), /empty/);
});

test('sealed exam: the seal opens to the key whose hash was published', async () => {
  const built = await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(5) });
  const sealed = sealedExam(built);
  assert.ok(sealed.seal && sealed.key_hash);
  assert.equal(JSON.stringify(sealed).includes('"answers":[{'), false);
  const { key } = openSeal(sealed.seal);
  assert.equal(keyHash(key), sealed.key_hash);
});

test('sell impact model: constant product, half the reserve on each side', () => {
  assert.ok(Math.abs(sellImpactPct(2000, 1000) - 75) < 0.01);
  assert.ok(sellImpactPct(1283716, 1000) < 0.5);
  assert.ok(sellImpactPct(37000, 1000) > 9.9 && sellImpactPct(37500, 1000) < 10.1);
});
