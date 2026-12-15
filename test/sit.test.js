import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const { sit, writeRun } = await import('../scripts/sit.mjs');
const { generateExam } = await import('../lib/exam.js');
const { keyHash } = await import('../lib/seal.js');
const { lookupBot } = await import('../lib/candidates/lookup.js');
const { claudeCandidates } = await import('../lib/candidates/claude.js');
const { fakeCg, fakeSol, seeded } = await import('./fixtures.js');

const generate = () => generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(11) });
const logs = [];
const log = (s) => logs.push(s);

test('sit: sits the available candidates, grades them, and says which were not available', async () => {
  const bot = { ...lookupBot, run: (a) => lookupBot.run({ ...a, cg: fakeCg() }) };
  const run = await sit({ candidates: [bot, ...claudeCandidates({})], generate, log });
  assert.equal(run.candidates.length, 1); assert.equal(run.candidates[0].id, 'lookup-bot');
  assert.deepEqual(run.unavailable.map((u) => u.id), ['claude-plain', 'claude-tools']);
  assert.ok(run.candidates[0].report.total === 10);
  assert.equal(run.exam.key_hash, keyHash(run.key), 'the stored key hashes to the published hash');
  assert.equal(JSON.stringify(run.exam).includes('"answers":[{'), false);
});

test('sit: a candidate that throws is recorded as not finished, with no score', async () => {
  const boom = { id: 'boom', name: 'Boom', description: 'd', available: () => ({ ok: true }), run: async () => { throw new Error('model declined'); } };
  const run = await sit({ candidates: [boom], generate, log });
  assert.equal(run.candidates[0].error, 'model declined'); assert.equal(run.candidates[0].report, undefined);
});

test('writeRun: writes the run, latest.json and an index', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'proctor-'));
  const bot = { ...lookupBot, run: (a) => lookupBot.run({ ...a, cg: fakeCg() }) };
  const run = await sit({ candidates: [bot], generate, log });
  const file = await writeRun(run, dir);
  assert.match(file, /^2\d{3}-.*\.json$/);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'latest.json'), 'utf8')), JSON.parse(await readFile(path.join(dir, 'runs', file), 'utf8')));
  const idx = JSON.parse(await readFile(path.join(dir, 'runs', 'index.json'), 'utf8'));
  assert.equal(idx[0].file, file); assert.match(idx[0].scores['lookup-bot'], /^\d+\/10$/);
  assert.equal((await readdir(path.join(dir, 'runs'))).length, 2);
});
