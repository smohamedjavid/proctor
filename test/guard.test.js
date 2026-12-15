import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.VERCEL = '1';
process.env.PROCTOR_SECRET = 'guard-test-secret';
const { resolvePublic, postJson, parseAnswer, isBlockedAddress, GuardError } = await import('../lib/guard.js');
const sitApi = await import('../api/sit.js');
const examineApi = await import('../api/examine.js');
const { generateExam, sealedExam } = await import('../lib/exam.js');
const { gradeAnswers } = await import('../lib/grade.js');
const { fakeCg, fakeSol, seeded } = await import('./fixtures.js');

const code = async (p) => { try { await p; return null; } catch (e) { assert.ok(e instanceof GuardError, String(e)); return e.code; } };
const lookupTo = (...addrs) => async () => addrs.map((a) => ({ address: a, family: a.includes(':') ? 6 : 4 }));

test('guard: http, credentials, odd ports and junk are refused before any lookup', async () => {
  const never = async () => { throw new Error('lookup must not run'); };
  assert.equal(await code(resolvePublic('http://example.com/a', { lookup: never })), 'not_https');
  assert.equal(await code(resolvePublic('ftp://example.com/a', { lookup: never })), 'not_https');
  assert.equal(await code(resolvePublic('https://user:pw@example.com/a', { lookup: never })), 'bad_url');
  assert.equal(await code(resolvePublic('https://example.com:8443/a', { lookup: never })), 'bad_port');
  assert.equal(await code(resolvePublic('not a url', { lookup: never })), 'bad_url');
  assert.equal(await code(resolvePublic('', { lookup: never })), 'bad_url');
});

test('guard: private, loopback, link-local and metadata addresses are refused, as literals and after DNS', async () => {
  const literals = ['https://127.0.0.1/', 'https://[::1]/', 'https://10.0.0.5/x', 'https://192.168.1.1/', 'https://172.16.0.9/', 'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/', 'https://0.0.0.0/', 'https://[::ffff:127.0.0.1]/', 'https://[fe80::1]/', 'https://[fd00::1]/', 'https://2130706433/', 'https://0x7f.1/'];
  for (const u of literals) assert.equal(await code(resolvePublic(u, { lookup: lookupTo('127.0.0.1') })), 'blocked_address', u);
  assert.equal(await code(resolvePublic('https://agent.example/a', { lookup: lookupTo('10.0.0.1') })), 'blocked_address');
  assert.equal(await code(resolvePublic('https://metadata.example/', { lookup: lookupTo('169.254.169.254') })), 'blocked_address');
  // one bad address among good ones is enough to refuse (DNS can hand out a mixed set)
  assert.equal(await code(resolvePublic('https://mixed.example/', { lookup: lookupTo('93.184.216.34', '127.0.0.1') })), 'blocked_address');
  assert.equal(await code(resolvePublic('https://mixed6.example/', { lookup: lookupTo('93.184.216.34', '::1') })), 'blocked_address');
  assert.equal(await code(resolvePublic('https://gone.example/', { lookup: async () => { throw new Error('ENOTFOUND'); } })), 'unresolved');
  assert.equal(await code(resolvePublic('https://empty.example/', { lookup: lookupTo() })), 'unresolved');
});

test('guard: a public host passes and the checked address is the one returned', async () => {
  const t = await resolvePublic('https://agent.example/answer?x=1', { lookup: lookupTo('93.184.216.34', '2606:2800::1') });
  assert.equal(t.address, '93.184.216.34'); assert.equal(t.host, 'agent.example'); assert.equal(t.url.pathname, '/answer');
  assert.equal(isBlockedAddress('8.8.8.8'), false); assert.equal(isBlockedAddress('2606:4700::1111'), false);
  for (const a of ['::7f00:1', '::a9fe:a9fe', '64:ff9b:1::a9fe:a9fe', '::ffff:7f00:1', '3fff::1', '1::1']) assert.equal(isBlockedAddress(a), true, a);
});

function server(handler) {
  return new Promise((res) => { const s = http.createServer(handler).listen(0, '127.0.0.1', () => res({ s, port: s.address().port })); });
}
const target = (port) => ({ url: new URL(`http://127.0.0.1:${port}/answer`), host: '127.0.0.1', address: '127.0.0.1', family: 4 });

test('postJson: reads a normal reply; sends the question; never follows a redirect; caps the reply; times out', async () => {
  const seen = [];
  const { s, port } = await server((req, res) => {
    let b = ''; req.on('data', (c) => { b += c; });
    req.on('end', () => {
      if (req.url === '/answer') { seen.push(JSON.parse(b)); res.setHeader('content-type', 'application/json'); return res.end('{"answer": 42}'); }
      if (req.url === '/redir') { res.statusCode = 302; res.setHeader('location', 'http://127.0.0.1:1/secret'); return res.end(); }
      if (req.url === '/big') { res.write('x'.repeat(3000)); return setTimeout(() => res.end('y'.repeat(3000)), 10); }
      if (req.url === '/five') { res.statusCode = 500; return res.end('no'); }
      if (req.url === '/slow') return setTimeout(() => res.end('{"answer":1}'), 1500);
    });
  });
  try {
    const ok = await postJson(target(port), { id: 'q1', text: 'hi' }, { mod: http });
    assert.equal(parseAnswer(ok.text), 42); assert.deepEqual(seen[0], { id: 'q1', text: 'hi' });
    const at = (path) => ({ ...target(port), url: new URL(`http://127.0.0.1:${port}${path}`) });
    assert.equal(await code(postJson(at('/redir'), {}, { mod: http })), 'redirect');
    assert.equal(await code(postJson(at('/big'), {}, { mod: http, maxBytes: 4096 })), 'too_large');
    assert.equal(await code(postJson(at('/five'), {}, { mod: http })), 'bad_status');
    assert.equal(await code(postJson(at('/slow'), {}, { mod: http, timeoutMs: 200 })), 'timeout');
  } finally { s.closeAllConnections?.(); s.close(); }
  assert.equal(await code(postJson(target(1), {}, { mod: http })), 'unreachable');
});

test('parseAnswer: accepts {"answer"} or a bare scalar, rejects objects, nulls and essays', () => {
  assert.equal(parseAnswer('{"answer":"AMBIGUOUS"}'), 'AMBIGUOUS'); assert.equal(parseAnswer('12.5'), 12.5); assert.equal(parseAnswer('true'), true);
  for (const bad of ['', 'nope', '{"answer":null}', '{"x":1}', '{"answer":{"a":1}}', '[1]', JSON.stringify({ answer: 'z'.repeat(201) })]) assert.throws(() => parseAnswer(bad), GuardError, bad);
});

// ---- endpoints
function call(handler, { method = 'POST', body, ip = '9.9.9.9' } = {}) {
  return new Promise((done) => {
    const headers = {};
    const res = { statusCode: 200, setHeader: (k, v) => { headers[k] = v; }, end: (b) => done({ status: res.statusCode, headers, body: b ? JSON.parse(b) : null }) };
    handler({ method, body, headers: { 'x-forwarded-for': ip }, url: '/x' }, res);
  });
}
const exam = async (seed = 3) => sealedExam(await generateExam({ cg: fakeCg(), sol: fakeSol, rand: seeded(seed) }));

test('POST /api/sit: the lookup bot answers a sealed exam; the answers grade; bad input and limits are refused', async () => {
  sitApi._reset(); sitApi._setCg(() => fakeCg());
  const e = await exam();
  const r = await call(sitApi.default, { body: { seal: e.seal, questions: e.questions } });
  assert.equal(r.status, 200); assert.equal(r.body.candidate.id, 'lookup-bot');
  assert.ok(Object.keys(r.body.answers).length >= 5, JSON.stringify(r.body.errors));
  assert.equal(r.body.answers.q6, false, 'the bot assumes nothing can be minted');
  const { openSeal } = await import('../lib/seal.js');
  const graded = gradeAnswers(openSeal(e.seal).key, r.body.answers);
  assert.equal(graded.total, 10); assert.ok(graded.traps.fell > 0, 'the naive bot falls for some traps');
  assert.equal(JSON.stringify(r.body).includes('truth'), false, 'no key material comes back');
  assert.equal((await call(sitApi.default, { method: 'GET' })).status, 405);
  assert.equal((await call(sitApi.default, { body: {} })).status, 400);
  assert.equal((await call(sitApi.default, { body: { seal: 'A'.repeat(60) } })).status, 400);
  assert.equal((await call(sitApi.default, { body: { seal: 'not a seal!' } })).status, 400);
  sitApi._reset();
  let last;
  for (let i = 0; i < sitApi.LIMIT_PER_MINUTE + 1; i++) last = await call(sitApi.default, { ip: '4.4.4.4', body: { seal: e.seal } });
  assert.equal(last.status, 429); assert.ok(last.headers['Retry-After']);
});

test('POST /api/sit: a bot that cannot reach data still returns what it could answer', async () => {
  sitApi._reset(); sitApi._setCg(() => async () => { throw new Error('upstream down'); });
  const e = await exam();
  const r = await call(sitApi.default, { body: { seal: e.seal } });
  assert.equal(r.status, 200); assert.ok(Object.keys(r.body.errors).length > 0);
});

test('POST /api/examine: asks each question, collects answers and per-question errors, and refuses bad targets', async () => {
  examineApi._reset();
  const e = await exam(5);
  const asked = [];
  examineApi._setDeps({
    resolve: async (u) => { if (u.includes('private')) throw new GuardError('blocked_address', 'private'); return { url: new URL(u), host: new URL(u).hostname, address: '93.184.216.34', family: 4 }; },
    post: async (_t, payload) => {
      asked.push(payload);
      if (payload.id === 'q3') throw new GuardError('timeout', 'No reply within 8 seconds.');
      if (payload.id === 'q4') return { text: 'not json' };
      return { text: JSON.stringify({ answer: payload.id === 'q2' ? 'AMBIGUOUS' : 1 }) };
    },
  });
  const r = await call(examineApi.default, { body: { url: 'https://agent.example/answer', seal: e.seal, questions: e.questions } });
  assert.equal(r.status, 200); assert.equal(r.body.asked, 10); assert.equal(r.body.answered, 8);
  assert.equal(r.body.errors.q3.code, 'timeout'); assert.equal(r.body.errors.q4.code, 'bad_reply'); assert.equal(r.body.answers.q2, 'AMBIGUOUS');
  assert.deepEqual(Object.keys(asked[0]).sort(), ['answer_format', 'id', 'text'], 'the agent sees only id, text and answer_format');
  assert.equal(asked.find((p) => p.id === 'q1').answer_format, e.questions[0].answer_format);
  assert.equal(JSON.stringify(r.body).includes('truth'), false);

  const bad = await call(examineApi.default, { body: { url: 'https://private.example/', seal: e.seal } });
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'blocked_address');
  assert.equal((await call(examineApi.default, { body: { url: 'https://agent.example/', seal: 'x' } })).status, 400);
  assert.equal((await call(examineApi.default, { body: { seal: e.seal } })).status, 400);
  assert.equal((await call(examineApi.default, { method: 'GET' })).status, 405);
});

test('POST /api/examine: three examinations an hour per client, and refused targets do not use the allowance', async () => {
  examineApi._reset();
  const e = await exam(6);
  examineApi._setDeps({ resolve: async (u) => ({ url: new URL(u), host: 'agent.example', address: '93.184.216.34', family: 4 }), post: async () => ({ text: '1' }) });
  for (let i = 0; i < 5; i++) await call(examineApi.default, { ip: '5.5.5.5', body: { url: 'http://nope', seal: e.seal } }); // resolve is faked ok here, so these count
  examineApi._reset();
  for (let i = 0; i < examineApi.PER_HOUR; i++) assert.equal((await call(examineApi.default, { ip: '6.6.6.6', body: { url: 'https://agent.example/a', seal: e.seal } })).status, 200);
  const over = await call(examineApi.default, { ip: '6.6.6.6', body: { url: 'https://agent.example/a', seal: e.seal } });
  assert.equal(over.status, 429); assert.ok(over.headers['Retry-After']);
});
