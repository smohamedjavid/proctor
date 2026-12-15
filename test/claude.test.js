import test from 'node:test';
import assert from 'node:assert/strict';
import { runClaude, claudeCandidates, DEFAULT_MODEL } from '../lib/candidates/claude.js';

const exam = { questions: [
  { id: 'q1', kind: 'live-price', text: 'Price of Solana?', answer_format: 'number (USD)', source: { endpoint: '/simple/price?ids=solana' } },
  { id: 'q9', kind: 'direction-24h', text: 'Up or down?', answer_format: 'choice: up | down', choices: ['up', 'down'], source: { endpoint: 'x' } },
] };

function mockApi(replies) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const r = replies.shift();
    if (!r) throw new Error('mock ran out of replies');
    return { ok: r.status === undefined || r.status < 400, status: r.status || 200, text: async () => JSON.stringify(r.json) };
  };
  return { fetchImpl, calls };
}
const msg = (content, stop_reason = 'end_turn', usage = { input_tokens: 10, output_tokens: 5 }) => ({ json: { content, stop_reason, usage } });
const use = (id, name, input) => ({ type: 'tool_use', id, name, input });

test('no tools: one call, submit_answers is the only tool, and the key is sent as a header', async () => {
  const { fetchImpl, calls } = mockApi([msg([use('t1', 'submit_answers', { answers: { q1: 55, q9: 'down' } })], 'tool_use')]);
  const out = await runClaude({ exam, tools: false, apiKey: 'sk-test', fetchImpl });
  assert.deepEqual(out.answers, { q1: 55, q9: 'down' });
  assert.equal(calls.length, 1);
  const { url, init, body } = calls[0];
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(init.headers['x-api-key'], 'sk-test');
  assert.equal(body.model, DEFAULT_MODEL); assert.equal(DEFAULT_MODEL, 'claude-sonnet-5-5');
  assert.deepEqual(body.tools.map((t) => t.name), ['submit_answers']);
  assert.equal(body.tool_choice, undefined, 'forced tool_choice is rejected by this model');
  assert.equal(body.temperature, undefined); assert.equal(body.thinking, undefined);
  assert.equal(body.fallbacks, 'default');
  const shown = JSON.stringify(body.messages[0].content);
  assert.equal(shown.includes('/simple/price'), false, 'the examinee is not shown the answer endpoint');
  assert.ok(shown.includes('Price of Solana?') && shown.includes('choices'));
  assert.equal(out.meta.usage.turns, 1);
});

test('with tools: coingecko_get runs through the allowlisted function, results go back in one message, then it submits', async () => {
  const cgCalls = [];
  const cg = async (path, query) => { cgCalls.push([path, query]); return { body: { solana: { usd: 55.7 } } }; };
  const { fetchImpl, calls } = mockApi([
    msg([{ type: 'thinking', thinking: '', signature: 'sig' }, use('t1', 'coingecko_get', { path: '/simple/price', query: { ids: 'solana' } }), use('t2', 'coingecko_get', { path: '/search/trending' })], 'tool_use'),
    msg([use('t3', 'submit_answers', { answers: { q1: 55.7 } })], 'tool_use'),
  ]);
  const out = await runClaude({ exam, tools: true, apiKey: 'k', fetchImpl, cg });
  assert.deepEqual(out.answers, { q1: 55.7 });
  assert.deepEqual(cgCalls, [['/simple/price', { ids: 'solana' }], ['/search/trending', {}]]);
  assert.deepEqual(calls[0].body.tools.map((t) => t.name), ['coingecko_get', 'submit_answers']);
  const second = calls[1].body.messages;
  assert.equal(second[1].role, 'assistant');
  assert.equal(second[1].content[0].type, 'thinking', 'the assistant turn goes back unchanged, thinking block included');
  assert.equal(second[2].role, 'user'); assert.equal(second[2].content.length, 2);
  assert.deepEqual(second[2].content.map((c) => c.tool_use_id), ['t1', 't2']);
  assert.equal(out.meta.usage.tool_calls, 2); assert.equal(out.meta.usage.turns, 2);
});

test('a refused CoinGecko call comes back to the model as an error result, not a crash', async () => {
  const cg = async () => { throw new Error('That path is not available through this proxy.'); };
  const { fetchImpl, calls } = mockApi([msg([use('t1', 'coingecko_get', { path: '/coins/list' })], 'tool_use'), msg([use('t2', 'submit_answers', { answers: {} })], 'tool_use')]);
  const out = await runClaude({ exam, tools: true, apiKey: 'k', fetchImpl, cg });
  const res = calls[1].body.messages[2].content[0];
  assert.equal(res.is_error, true); assert.match(res.content, /not available/);
  assert.equal(out.meta.errors.length, 1);
});

test('the plain candidate cannot call the data tool even if it tries', async () => {
  const cg = async () => { throw new Error('must not be called'); };
  const { fetchImpl, calls } = mockApi([msg([use('t1', 'coingecko_get', { path: '/search/trending' })], 'tool_use'), msg([use('t2', 'submit_answers', { answers: { q1: 1 } })], 'tool_use')]);
  const out = await runClaude({ exam, tools: false, apiKey: 'k', fetchImpl, cg });
  assert.equal(calls[1].body.messages[2].content[0].is_error, true);
  assert.deepEqual(out.answers, { q1: 1 });
});

test('stopping without submitting gets one nudge, then fails honestly; JSON in text is accepted', async () => {
  let m = mockApi([msg([{ type: 'text', text: 'I think so.' }]), msg([use('t', 'submit_answers', { answers: { q1: 2 } })], 'tool_use')]);
  assert.deepEqual((await runClaude({ exam, tools: false, apiKey: 'k', fetchImpl: m.fetchImpl })).answers, { q1: 2 });
  m = mockApi([msg([{ type: 'text', text: 'nope' }]), msg([{ type: 'text', text: 'still nope' }])]);
  await assert.rejects(runClaude({ exam, tools: false, apiKey: 'k', fetchImpl: m.fetchImpl }), /without submitting/);
  m = mockApi([msg([{ type: 'text', text: 'Here: {"answers": {"q1": 3}}' }])]);
  const out = await runClaude({ exam, tools: false, apiKey: 'k', fetchImpl: m.fetchImpl });
  assert.deepEqual(out.answers, { q1: 3 }); assert.match(out.meta.note, /parsed from text/);
});

test('refusals, truncation, API errors and endless loops throw; nothing is invented', async () => {
  await assert.rejects(runClaude({ exam, tools: false, apiKey: 'k', fetchImpl: mockApi([{ json: { content: [], stop_reason: 'refusal', stop_details: { category: 'cyber' }, usage: {} } }]).fetchImpl }), /declined.*cyber/);
  await assert.rejects(runClaude({ exam, tools: false, apiKey: 'k', fetchImpl: mockApi([msg([], 'max_tokens')]).fetchImpl }), /output tokens/);
  await assert.rejects(runClaude({ exam, tools: false, apiKey: 'k', fetchImpl: mockApi([{ status: 401, json: { error: { message: 'invalid x-api-key' } } }]).fetchImpl }), /401.*invalid x-api-key/);
  const loop = Array.from({ length: 3 }, (_, i) => msg([use(`t${i}`, 'coingecko_get', { path: '/search/trending' })], 'tool_use'));
  await assert.rejects(runClaude({ exam, tools: true, apiKey: 'k', fetchImpl: mockApi(loop).fetchImpl, cg: async () => ({ body: {} }), maxTurns: 3 }), /within 3 turns/);
});

test('availability follows ANTHROPIC_API_KEY, and PROCTOR_MODEL overrides the model (without the fallbacks parameter)', async () => {
  const off = claudeCandidates({});
  assert.deepEqual(off.map((c) => c.id), ['claude-plain', 'claude-tools']);
  assert.equal(off[0].available().ok, false); assert.match(off[0].available().reason, /ANTHROPIC_API_KEY/);
  const on = claudeCandidates({ ANTHROPIC_API_KEY: 'k', PROCTOR_MODEL: 'claude-opus-5-5' });
  assert.equal(on[1].available().ok, true); assert.equal(on[1].model, 'claude-opus-5-5');
  const { fetchImpl, calls } = mockApi([msg([use('t', 'submit_answers', { answers: { q1: 1 } })], 'tool_use')]);
  await on[0].run({ exam, fetchImpl });
  assert.equal(calls[0].body.model, 'claude-opus-5-5'); assert.equal(calls[0].body.fallbacks, undefined);
});
