import test from 'node:test';
import assert from 'node:assert/strict';

process.env.VERCEL = '1'; // trust x-forwarded-for, as on Vercel
process.env.PROCTOR_SECRET = 'api-test-secret';
const examApi = await import('../api/exam.js');
const gradeApi = await import('../api/grade.js');
const cgApi = await import('../api/cg.js');
const { generateExam, sealedExam } = await import('../lib/exam.js');
const { keyHash } = await import('../lib/seal.js');
const { fakeCg, fakeSol, seeded } = await import('./fixtures.js');
const { resolve, ALLOWLIST, _resetForTests } = await import('../lib/cg.js');

function call(handler, { method = 'GET', query = {}, body, ip = '9.9.9.9', url = '/x' } = {}) {
  return new Promise((done) => {
    const headers = {};
    const res = { statusCode: 200, setHeader: (k, v) => { headers[k] = v; }, end: (b) => done({ status: res.statusCode, headers, body: b ? JSON.parse(b) : null }) };
    handler({ method, query, body, headers: { 'x-forwarded-for': ip }, url }, res);
  });
}
let gens = 0;
examApi._setGenerator(async () => { gens++; return sealedExam(await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(gens) })); });

test('GET /api/exam returns questions, key_hash and seal, and caches for ten minutes', async () => {
  examApi._reset(); gens = 0;
  const a = await call(examApi.default);
  assert.equal(a.status, 200); assert.equal(a.body.questions.length, 10);
  assert.match(a.body.key_hash, /^[0-9a-f]{64}$/); assert.ok(a.body.seal);
  assert.equal(a.headers['X-Cache'], 'miss');
  const b = await call(examApi.default);
  assert.equal(b.headers['X-Cache'], 'hit'); assert.equal(b.body.exam_id, a.body.exam_id); assert.equal(gens, 1);
  const c = await call(examApi.default, { query: { fresh: '1' } });
  assert.notEqual(c.body.exam_id, a.body.exam_id); assert.equal(gens, 2);
});

test('exam: concurrent first requests share one generation', async () => {
  examApi._reset(); gens = 0;
  const rs = await Promise.all([call(examApi.default), call(examApi.default), call(examApi.default)]);
  assert.equal(gens, 1); assert.equal(new Set(rs.map((r) => r.body.exam_id)).size, 1);
});

test('exam: wrong method, per-minute limit, and the fresh-exam hourly limit', async () => {
  examApi._reset();
  assert.equal((await call(examApi.default, { method: 'POST' })).status, 405);
  let last;
  for (let i = 0; i < examApi.LIMIT_PER_MINUTE + 1; i++) last = await call(examApi.default, { ip: '2.2.2.2' });
  assert.equal(last.status, 429); assert.ok(last.headers['Retry-After']);
  examApi._reset();
  for (let i = 0; i < examApi.FRESH_PER_HOUR; i++) assert.equal((await call(examApi.default, { ip: '3.3.3.3', query: { fresh: '1' } })).status, 200);
  assert.equal((await call(examApi.default, { ip: '3.3.3.3', query: { fresh: '1' } })).status, 429);
  assert.equal((await call(examApi.default, { ip: '3.3.3.3' })).status, 200, 'the cached exam is still served');
});

test('exam: a generation failure is a plain 502, not a stack trace', async () => {
  examApi._reset();
  examApi._setGenerator(async () => { throw new Error('secret internals'); });
  const r = await call(examApi.default);
  assert.equal(r.status, 502); assert.equal(JSON.stringify(r.body).includes('secret'), false);
  examApi._setGenerator(async () => sealedExam(await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(1) })));
});

test('POST /api/grade: full round trip grades, reveals the key, and the hash checks out', async () => {
  examApi._reset(); gradeApi._reset();
  const exam = (await call(examApi.default)).body;
  const g = await call(gradeApi.default, { method: 'POST', body: { seal: exam.seal, answers: { q1: 100, q2: 'AMBIGUOUS', q3: 'NOT_FOUND' } } });
  assert.equal(g.status, 200);
  assert.equal(g.body.report.score, 3); assert.equal(g.body.report.total, 10);
  assert.equal(g.body.key_hash, exam.key_hash, 'the revealed key hashes to what was published first');
  assert.equal(keyHash(g.body.key), exam.key_hash);
  assert.equal(g.body.report.results[0].source.endpoint, exam.questions[0].source.endpoint);
});

test('grade: tampered seal, junk, wrong shapes, wrong method, oversize', async () => {
  examApi._reset(); gradeApi._reset();
  const exam = (await call(examApi.default)).body;
  const mid = Math.floor(exam.seal.length / 2);
  const bad = exam.seal.slice(0, mid) + (exam.seal[mid] === 'A' ? 'B' : 'A') + exam.seal.slice(mid + 1);
  assert.equal((await call(gradeApi.default, { method: 'POST', body: { seal: bad, answers: {} } })).body.error, 'bad_seal');
  assert.equal((await call(gradeApi.default, { method: 'POST', body: { seal: 'x', answers: {} } })).status, 400);
  assert.equal((await call(gradeApi.default, { method: 'POST', body: { answers: {} } })).status, 400);
  assert.equal((await call(gradeApi.default, { method: 'POST', body: { seal: exam.seal, answers: [1] } })).status, 400);
  assert.equal((await call(gradeApi.default, { method: 'POST', body: '{nope' })).status, 400);
  assert.equal((await call(gradeApi.default, { method: 'GET' })).status, 405);
});

test('grade: a seal older than 30 minutes is refused with 410', async () => {
  gradeApi._reset();
  const built = await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(3), now: () => new Date(Date.now() - 31 * 60000) });
  const r = await call(gradeApi.default, { method: 'POST', body: { seal: sealedExam(built).seal, answers: {} } });
  assert.equal(r.status, 410); assert.equal(r.body.error, 'seal_expired');
});

test('grade: rate limited per client', async () => {
  gradeApi._reset();
  let last;
  for (let i = 0; i < gradeApi.LIMIT_PER_MINUTE + 1; i++) last = await call(gradeApi.default, { method: 'POST', body: { seal: 'x' }, ip: '4.4.4.4' });
  assert.equal(last.status, 429);
});

test('the CoinGecko proxy: only allowlisted paths and parameters go upstream', () => {
  const m = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263';
  const r = resolve('/simple/price', { ids: 'solana,bitcoin' });
  assert.equal(r.endpoint, '/simple/price?ids=solana%2Cbitcoin&vs_currencies=usd');
  assert.ok(resolve(`/onchain/networks/solana/tokens/${m}/pools`, { page: '2' }).endpoint);
  assert.equal(resolve('/coins/list', {}).status, 404);
  assert.equal(resolve('/key', {}).status, 404);
  assert.equal(resolve('https://evil.example/x', {}).status, 400);
  assert.equal(resolve('/search', {}).status, 400);
  assert.equal(resolve('/search', { query: '<script>' }).status, 400);
  assert.equal(resolve('/search', { query: 'a', vs_currency: 'eur' }).status, 400);
  assert.equal(resolve('/coins/markets', { per_page: '999' }).status, 400);
  assert.equal(resolve('/coins/markets', { constructor: 'x' }).status, 400);
  assert.equal(resolve(`/onchain/networks/eth/tokens/${m}`, {}).status, 404);
  assert.equal(resolve('/onchain/networks/solana/tokens/short', {}).status, 400);
  assert.equal(resolve('/simple/price', { ids: 'a'.repeat(500) }).status, 400);
  assert.ok(ALLOWLIST.every((r) => r.ttl > 0));
});

test('the proxy handler: GET only, 400 on bad paths, and a plain error with no key configured', async () => {
  _resetForTests(); cgApi._reset();
  assert.equal((await call(cgApi.default, { method: 'POST' })).status, 405);
  assert.equal((await call(cgApi.default, { query: { path: '/nope' } })).status, 404);
  const saved = process.env.COINGECKO_API_KEY; delete process.env.COINGECKO_API_KEY;
  const r = await call(cgApi.default, { query: { path: '/search/trending' } });
  assert.equal(r.status, 500); assert.equal(r.body.error, 'not_configured');
  if (saved) process.env.COINGECKO_API_KEY = saved;
});

test('sample agent: POST only, validates the body, answers NOT_FOUND for an unknown question', async () => {
  const { default: handler, _reset } = await import('../api/sample-agent.js');
  _reset();
  const call = async (method, body) => {
    const { Readable } = await import('node:stream');
    const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
    req.method = method; req.headers = { 'content-type': 'application/json' }; req.socket = { remoteAddress: '203.0.113.9' };
    let status, out = '';
    const res = { setHeader() {}, writeHead(s) { status = s; }, set statusCode(s) { status = s; }, get statusCode() { return status; }, end(b) { out = b || ''; } };
    await handler(req, res);
    return { status, json: out ? JSON.parse(out) : null };
  };
  assert.equal((await call('GET')).status, 405);
  assert.equal((await call('POST', 'nope')).status, 400);
  assert.equal((await call('POST', { id: 'q1' })).status, 400);
  const r = await call('POST', { id: 'qx', text: 'What is the weather?', answer_format: 'text' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { answer: 'NOT_FOUND' });
});
