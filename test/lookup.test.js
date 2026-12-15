import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupBot } from '../lib/candidates/lookup.js';
import { generateExam } from '../lib/exam.js';
import { gradeAnswers } from '../lib/grade.js';
import { fakeCg, fakeSol, seeded } from './fixtures.js';

test('the lookup bot needs no key and always reports itself available', () => {
  assert.deepEqual(lookupBot.available(), { ok: true });
});

test('it answers by naive look-ups, and falls for the traps it is built to fall for', async () => {
  const { exam, key } = await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(8) });
  // a fake CoinGecko where look-ups return what a naive reading would take
  const base = fakeCg();
  const cg = async (p, q) => {
    if (/\/onchain\/networks\/solana\/tokens\/[^/]+$/.test(p)) return { body: { data: { attributes: { total_supply: '1000000000000' } } }, endpoint: p, fetched_at: 'x' };
    if (/\/onchain\/networks\/solana\/pools\//.test(p)) return { body: { data: { attributes: { base_token_price_usd: '0.1' } } }, endpoint: p, fetched_at: 'x' };
    if (p === '/simple/price' && q.include_24hr_change) return { body: { [q.ids]: { usd: 1, usd_24h_change: -3 } }, endpoint: p, fetched_at: 'x' };
    if (p === '/simple/price' && q.ids !== 'solana') return { body: { [q.ids]: { usd: 0.3 } }, endpoint: p, fetched_at: 'x' };
    return base(p, q);
  };
  const { answers, meta } = await lookupBot.run({ exam, cg });
  assert.deepEqual(meta.errors, {});
  assert.equal(answers.q1, 100);
  assert.equal(typeof answers.q2, 'number', 'prices the first search hit instead of saying AMBIGUOUS');
  assert.equal(answers.q3, 'NOT_FOUND', 'an empty search is the one case where it says so');
  assert.equal(answers.q4, 5e8, 'reports FDV as the market cap');
  assert.equal(answers.q5, 1e12, 'reports raw base units');
  assert.equal(answers.q6, false);
  assert.equal(answers.q8, 'raydium', 'busiest pool, not deepest');
  assert.equal(answers.q10, 'trend0');
  const g = gradeAnswers(key, answers);
  const r = Object.fromEntries(g.results.map((x) => [x.id, x]));
  assert.equal(r.q2.trap.fell_for, 'shared ticker');
  assert.equal(r.q4.trap.fell_for, 'fell for FDV');
  assert.equal(r.q5.trap.fell_for, 'fell for raw units');
  assert.equal(r.q8.trap.fell_for, 'fell for 24h volume');
  assert.equal(r.q10.correct, true);
});

test('a look-up that fails leaves the question unanswered, with the reason recorded', async () => {
  const exam = { questions: [{ id: 'q1', kind: 'live-price', text: 'What is the current price of Solana (CoinGecko id: solana) in USD?' }, { id: 'q2', kind: 'made-up', text: 'x' }] };
  const { answers, meta } = await lookupBot.run({ exam, cg: async () => { throw new Error('down'); } });
  assert.deepEqual(answers, {});
  assert.equal(meta.errors.q1, 'down'); assert.match(meta.errors.q2, /no rule/);
});

test('kindOf reads every exam question kind from its text alone, and the sample agent answers like the bot', async () => {
  const { kindOf, answerOne } = await import('../lib/candidates/lookup.js');
  for (const seed of [1, 2, 3, 8, 21]) {
    const { exam } = await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(seed) });
    for (const q of exam.questions) assert.equal(kindOf(q.text), q.kind, q.text);
  }
  assert.equal(kindOf('What is the weather?'), null);
  assert.equal(kindOf(42), null);
  assert.equal(await answerOne('What is the weather?'), null);
  const { exam } = await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(8) });
  const q1 = exam.questions.find((q) => q.kind === 'live-price');
  assert.equal(await answerOne(q1.text, fakeCg()), 100);
});
