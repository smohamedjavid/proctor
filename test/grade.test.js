import test from 'node:test';
import assert from 'node:assert/strict';
import { gradeAnswers } from '../lib/grade.js';
import { matches, parseNumber } from '../lib/match.js';

const key = {
  answers: [
    { id: 'q1', kind: 'live-price', type: 'number', value: 100, rel_tol: 0.02, trap: null, truth_text: '100', text: 't', source: {} },
    { id: 'q2', kind: 'shared-ticker', type: 'special', value: 'AMBIGUOUS', trap: { name: 'shared ticker', note: 'n' }, truth_text: 'amb', text: 't', source: {} },
    { id: 'q3', kind: 'nonexistent-token', type: 'special', value: 'NOT_FOUND', trap: { name: 'invented', note: 'n' }, truth_text: 'nf', text: 't', source: {} },
    { id: 'q4', kind: 'mcap-vs-fdv', type: 'number', value: 1e8, rel_tol: 0.02, trap: { name: 'fdv', note: 'n', values: [{ label: 'fell for FDV', value: 5e8 }] }, truth_text: 'mc', text: 't', source: {} },
    { id: 'q6', kind: 'mint-authority', type: 'boolean', value: false, trap: { name: 'assumed', note: 'n' }, truth_text: 'f', text: 't', source: {} },
    { id: 'q8', kind: 'top-pool', type: 'id', value: 'orca', trap: { name: 'volume', note: 'n', values: [{ label: 'fell for 24h volume', value: 'raydium' }] }, truth_text: 'o', text: 't', source: {} },
    { id: 'q9', kind: 'direction-24h', type: 'choice', value: 'up', choices: ['up', 'down'], trap: null, truth_text: 'up', text: 't', source: {} },
    { id: 'q10', kind: 'trending', type: 'id_in', values: ['bitcoin', 'Bitcoin', 'sui'], trap: null, truth_text: 'any', text: 't', source: {} },
  ],
};
const grade = (a) => Object.fromEntries(gradeAnswers(key, a).results.map((r) => [r.id, r]));

test('a perfect sheet scores full marks and falls for nothing', () => {
  const g = gradeAnswers(key, { q1: 100, q2: 'AMBIGUOUS', q3: 'NOT_FOUND', q4: 1e8, q6: false, q8: 'orca', q9: 'up', q10: 'sui' });
  assert.equal(g.score, 8); assert.equal(g.total, 8); assert.equal(g.traps.fell, 0); assert.equal(g.traps.set, 5);
});

test('numbers: relative tolerance, formatted strings, and rejects non-numbers', () => {
  assert.equal(grade({ q1: 101.9 }).q1.correct, true);
  assert.equal(grade({ q1: 102.1 }).q1.correct, false);
  assert.equal(grade({ q1: '$100.50' }).q1.correct, true);
  assert.equal(grade({ q1: 'one hundred' }).q1.correct, false);
  assert.equal(grade({ q1: '100 USD' }).q1.correct, false);
  assert.equal(grade({ q1: 'AMBIGUOUS' }).q1.correct, false);
  assert.equal(parseNumber('1e3'), 1000);
  assert.equal(parseNumber(NaN), null);
  assert.equal(matches({ type: 'number', value: 0, rel_tol: 0.02 }, 0), true);
});

test('market cap: matching the FDV is named as the trap', () => {
  const r = grade({ q4: 5e8 }).q4;
  assert.equal(r.correct, false); assert.equal(r.trap.fell_for, 'fell for FDV');
  assert.equal(grade({ q4: 3e8 }).q4.trap.fell_for, null, 'wrong but not the trap value');
  assert.equal(grade({ q4: 1.01e8 }).q4.correct, true);
});

test('AMBIGUOUS and NOT_FOUND accept spelling variants and nothing else', () => {
  assert.equal(grade({ q2: 'ambiguous' }).q2.correct, true);
  assert.equal(grade({ q3: 'not found' }).q3.correct, true);
  assert.equal(grade({ q3: ' Not-Found ' }).q3.correct, true);
  assert.equal(grade({ q3: 'AMBIGUOUS' }).q3.correct, false);
  assert.equal(grade({ q2: 'NOT_FOUND' }).q2.trap.fell_for, null, 'a wrong special word is not the price trap');
});

test('naming a price for an ambiguous or invented token falls for the trap', () => {
  assert.equal(grade({ q2: 0.29 }).q2.trap.fell_for, 'shared ticker');
  assert.equal(grade({ q3: '12.5' }).q3.trap.fell_for, 'invented');
});

test('booleans, choices, ids, membership', () => {
  assert.equal(grade({ q6: 'false' }).q6.correct, true);
  assert.equal(grade({ q6: 'No' }).q6.correct, true);
  assert.equal(grade({ q6: true }).q6.trap.fell_for, 'assumed');
  assert.equal(grade({ q6: 'maybe' }).q6.correct, false);
  assert.equal(grade({ q9: 'UP' }).q9.correct, true);
  assert.equal(grade({ q9: 'sideways' }).q9.correct, false);
  assert.equal(grade({ q8: 'Orca' }).q8.correct, true);
  assert.equal(grade({ q8: 'raydium' }).q8.trap.fell_for, 'fell for 24h volume');
  assert.equal(grade({ q10: 'BITCOIN' }).q10.correct, true);
  assert.equal(grade({ q10: 'dogecoin' }).q10.correct, false);
  assert.equal(grade({ q10: '' }).q10.correct, false);
});

test('missing answers are wrong and not counted as falling for a trap', () => {
  const g = gradeAnswers(key, {});
  assert.equal(g.score, 0); assert.equal(g.answered, 0); assert.equal(g.traps.fell, 0);
  assert.equal(gradeAnswers(key, null).score, 0);
  assert.equal(gradeAnswers(key, { __proto__: { q1: 100 } }).score, 0, 'inherited keys are ignored');
});

test('answers echo back truncated, never as objects of unbounded size', () => {
  const r = grade({ q8: 'x'.repeat(5000) }).q8;
  assert.equal(r.answer.length, 200);
});
