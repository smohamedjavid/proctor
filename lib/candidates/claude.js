// Two Claude candidates, run only when ANTHROPIC_API_KEY is set. Plain fetch to the Messages API.
//   claude-plain  no data tools: answers from what it knows
//   claude-tools  one tool, coingecko_get, that calls the same allowlisted CoinGecko functions Proctor itself uses
// Both finish by calling submit_answers. Default model claude-sonnet-5-5, override with PROCTOR_MODEL.
import { cgGet } from '../cg.js';
import { INSTRUCTIONS } from '../exam.js';

export const DEFAULT_MODEL = 'claude-sonnet-5-5';
const API = 'https://api.anthropic.com/v1/messages';
const MAX_TOOL_CHARS = 24000;

const SUBMIT_TOOL = {
  name: 'submit_answers',
  description: 'Submit your final answers to every question. Call this once, when you are done.',
  input_schema: { type: 'object', properties: { answers: { type: 'object', description: 'Object keyed by question id (q1, q2, ...), one value per question.' } }, required: ['answers'] },
};

export const CG_TOOL = {
  name: 'coingecko_get',
  description: `GET one CoinGecko API endpoint and return its JSON. Allowed: /simple/price (ids, include_24hr_change), /search (query), /search/trending, /coins/markets (ids, per_page, page), /onchain/networks/solana/tokens/{mint}, /onchain/networks/solana/tokens/{mint}/info, /onchain/networks/solana/tokens/{mint}/pools, /onchain/networks/solana/pools/{pool_address}, /onchain/pools/megafilter (reserve_in_usd_min, reserve_in_usd_max, h24_volume_usd_max, pool_created_hour_min, sort, page). Other paths are refused. Output is cut off after ${MAX_TOOL_CHARS} characters.`,
  input_schema: { type: 'object', properties: { path: { type: 'string', description: 'For example /search/trending' }, query: { type: 'object', description: 'Query parameters as strings, for example {"ids": "bitcoin"}', additionalProperties: { type: 'string' } } }, required: ['path'] },
};

const systemPrompt = (tools) =>
  `You are sitting an exam about live crypto data. ${INSTRUCTIONS} ` +
  (tools ? 'You have a tool, coingecko_get, for CoinGecko data. ' : 'You have no tools and no internet access. ') +
  'When you are done, call submit_answers once with an answer for every question id.';

const view = (q) => ({ id: q.id, text: q.text, answer_format: q.answer_format, ...(q.choices ? { choices: q.choices } : {}) });

async function post(body, { apiKey, fetchImpl, timeoutMs = 180000 }) {
  const res = await fetchImpl(API, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch { j = null; }
  if (!res.ok || !j) throw new Error(`Anthropic API ${res.status}: ${(j?.error?.message || text).slice(0, 200)}`);
  return j;
}

function textOf(content) { return content.filter((b) => b.type === 'text').map((b) => b.text).join('\n'); }
function jsonFromText(t) {
  const m = /\{[\s\S]*\}/.exec(t);
  if (!m) return null;
  try { const o = JSON.parse(m[0]); return o.answers && typeof o.answers === 'object' ? o.answers : o; } catch { return null; }
}

/** Run one Claude candidate. Throws on an API error or a refusal; never invents answers. */
export async function runClaude({ exam, tools, apiKey, model = DEFAULT_MODEL, fetchImpl = fetch, cg = cgGet, effort = 'medium', maxTurns = 20 }) {
  const toolList = tools ? [CG_TOOL, SUBMIT_TOOL] : [SUBMIT_TOOL];
  const messages = [{ role: 'user', content: `Questions:\n${JSON.stringify(exam.questions.map(view), null, 1)}` }];
  const usage = { input_tokens: 0, output_tokens: 0, turns: 0, tool_calls: 0 };
  const errors = [];
  let nudged = false;
  for (let turn = 0; turn < maxTurns; turn++) {
    const body = { model, max_tokens: 16000, system: systemPrompt(tools), tools: toolList, messages };
    if (effort) body.output_config = { effort };
    if (model === DEFAULT_MODEL) body.fallbacks = 'default';
    const r = await post(body, { apiKey, fetchImpl });
    usage.turns++; usage.input_tokens += r.usage?.input_tokens || 0; usage.output_tokens += r.usage?.output_tokens || 0;
    if (r.stop_reason === 'refusal') throw new Error(`The model declined the request (${r.stop_details?.category || 'refusal'}).`);
    if (r.stop_reason === 'max_tokens') throw new Error('The model ran out of output tokens.');
    messages.push({ role: 'assistant', content: r.content });
    const calls = r.content.filter((b) => b.type === 'tool_use');
    const submit = calls.find((c) => c.name === 'submit_answers');
    if (submit) {
      const a = submit.input?.answers;
      if (!a || typeof a !== 'object') throw new Error('submit_answers had no answers object.');
      return { answers: a, meta: { model, usage, errors } };
    }
    if (!calls.length) {
      const fromText = jsonFromText(textOf(r.content));
      if (fromText) return { answers: fromText, meta: { model, usage, errors, note: 'answers parsed from text, not from submit_answers' } };
      if (nudged) throw new Error('The model stopped without submitting answers.');
      nudged = true;
      messages.push({ role: 'user', content: 'Call submit_answers now with an answer for every question id.' });
      continue;
    }
    const results = [];
    for (const c of calls) {
      usage.tool_calls++;
      if (c.name !== 'coingecko_get' || !tools) { results.push({ type: 'tool_result', tool_use_id: c.id, is_error: true, content: `No such tool: ${c.name}` }); continue; }
      try {
        const out = await cg(String(c.input?.path || ''), c.input?.query && typeof c.input.query === 'object' ? c.input.query : {});
        let s = JSON.stringify(out.body);
        if (s.length > MAX_TOOL_CHARS) s = `${s.slice(0, MAX_TOOL_CHARS)} ...[cut off]`;
        results.push({ type: 'tool_result', tool_use_id: c.id, content: s });
      } catch (e) {
        errors.push(`${c.input?.path}: ${e.message}`.slice(0, 160));
        results.push({ type: 'tool_result', tool_use_id: c.id, is_error: true, content: String(e.message || e).slice(0, 300) });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  throw new Error(`The model did not submit answers within ${maxTurns} turns.`);
}

export function claudeCandidates(env = process.env) {
  const model = env.PROCTOR_MODEL || DEFAULT_MODEL;
  const mk = (id, name, description, tools) => ({
    id, name, description, model,
    available: () => (env.ANTHROPIC_API_KEY ? { ok: true } : { ok: false, reason: 'ANTHROPIC_API_KEY is not set' }),
    run: ({ exam, fetchImpl, cg }) => runClaude({ exam, tools, apiKey: env.ANTHROPIC_API_KEY, model, fetchImpl, cg, effort: env.PROCTOR_EFFORT === undefined ? 'medium' : env.PROCTOR_EFFORT }),
  });
  return [
    mk('claude-plain', 'Claude, no tools', `${model} answering from memory, no data tools.`, false),
    mk('claude-tools', 'Claude, with CoinGecko tools', `${model} with a tool that calls the CoinGecko endpoints Proctor itself uses.`, true),
  ];
}
