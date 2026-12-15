// POST /api/examine  {url, seal, questions?}  -> Proctor asks YOUR agent each question of that exam.
// For every question it POSTs {id, text, answer_format} to your https endpoint and reads {"answer": ...} back.
// Returns {answers, errors}; grade with /api/grade. See README, "Examine your own agent".
import { resolvePublic, postJson, parseAnswer, GuardError } from '../lib/guard.js';
import { questionsFromSeal, sealProblem } from '../lib/sitting.js';
import { makeWindowLimiter, makeHourLimiter, clientIp, send, readJson } from '../lib/limits.js';

export const LIMIT_PER_MINUTE = 6;
export const PER_HOUR = 3;
export const TIMEOUT_MS = 8000;
export const MAX_REPLY_BYTES = 4096;
export const CONCURRENCY = 4;
const limiter = makeWindowLimiter({ perMinute: LIMIT_PER_MINUTE });
const hourly = makeHourLimiter({ perHour: PER_HOUR });
let deps = { resolve: resolvePublic, post: postJson };
export const _reset = () => { limiter.reset(); hourly.reset(); };
export const _setDeps = (d) => { deps = { ...deps, ...d }; };
const NO_STORE = { 'Cache-Control': 'no-store' };

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed', message: 'Use POST with {"url": ..., "seal": ...}.' }, { Allow: 'POST', ...NO_STORE });
  const ip = clientIp(req);
  const rate = limiter.check(ip);
  if (!rate.ok) return send(res, 429, { error: 'rate_limited', message: `Too many requests. Try again in ${rate.retryAfter} seconds.`, retryAfter: rate.retryAfter }, { 'Retry-After': String(rate.retryAfter), ...NO_STORE });
  let body;
  try { body = await readJson(req); } catch (e) {
    return send(res, e.kind === 'too_large' ? 413 : 400, { error: 'bad_request', message: e.kind === 'too_large' ? 'Request body too large.' : 'The body is not valid JSON.' }, NO_STORE);
  }
  if (!body || typeof body !== 'object' || typeof body.url !== 'string' || typeof body.seal !== 'string') return send(res, 400, { error: 'bad_request', message: 'Send {"url": "https://your-agent.example/answer", "seal": <from /api/exam>}.' }, NO_STORE);
  if (body.url.length > 500) return send(res, 400, { error: 'bad_url', message: 'That URL is too long.' }, NO_STORE);
  const sealed = questionsFromSeal(body.seal, body.questions);
  if (sealed.error) { const p = sealProblem(sealed.error); return send(res, p.status, p.body, NO_STORE); }
  let target;
  try { target = await deps.resolve(body.url); } catch (e) {
    if (e instanceof GuardError) return send(res, 400, { error: e.code, message: e.message }, NO_STORE);
    return send(res, 400, { error: 'bad_url', message: 'That URL cannot be used.' }, NO_STORE);
  }
  const t = hourly.take(ip);
  if (!t.ok) return send(res, 429, { error: 'rate_limited', message: `Examinations are limited to ${PER_HOUR} an hour per connection. Try again in ${t.retryAfter} seconds.`, retryAfter: t.retryAfter }, { 'Retry-After': String(t.retryAfter), ...NO_STORE });

  const answers = {}, errors = {};
  let next = 0;
  const worker = async () => {
    while (next < sealed.questions.length) {
      const q = sealed.questions[next++];
      try {
        const r = await deps.post(target, { id: q.id, text: q.text, answer_format: q.answer_format }, { timeoutMs: TIMEOUT_MS, maxBytes: MAX_REPLY_BYTES });
        answers[q.id] = parseAnswer(r.text);
      } catch (e) { errors[q.id] = e instanceof GuardError ? { code: e.code, message: e.message } : { code: 'unreachable', message: 'Could not reach the endpoint.' }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, sealed.questions.length) }, worker));
  const answered = Object.keys(answers).length;
  return send(res, 200, { host: target.host, answered, asked: sealed.questions.length, answers, errors }, NO_STORE);
}
