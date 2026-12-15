// POST /api/sit  {seal, questions?}  -> the keyless lookup bot sits that exam: {answers, errors, candidate}.
// The bot sees only what any candidate sees (question text and kind) and answers from live CoinGecko data.
// Grade the result with /api/grade as usual.
import { lookupBot } from '../lib/candidates/lookup.js';
import { cgGet } from '../lib/cg.js';
import { questionsFromSeal, sealProblem } from '../lib/sitting.js';
import { makeWindowLimiter, makeHourLimiter, clientIp, send, readJson } from '../lib/limits.js';

export const LIMIT_PER_MINUTE = 10;
export const PER_HOUR = 20;
const limiter = makeWindowLimiter({ perMinute: LIMIT_PER_MINUTE });
const hourly = makeHourLimiter({ perHour: PER_HOUR });
let cgFor = (ip) => (path, params) => cgGet(path, params, { ip });
export const _reset = () => { limiter.reset(); hourly.reset(); };
export const _setCg = (fn) => { cgFor = fn; };
const NO_STORE = { 'Cache-Control': 'no-store' };

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed', message: 'Use POST with {"seal": ...}.' }, { Allow: 'POST', ...NO_STORE });
  const ip = clientIp(req);
  const rate = limiter.check(ip);
  if (!rate.ok) return send(res, 429, { error: 'rate_limited', message: `Too many requests. Try again in ${rate.retryAfter} seconds.`, retryAfter: rate.retryAfter }, { 'Retry-After': String(rate.retryAfter), ...NO_STORE });
  let body;
  try { body = await readJson(req); } catch (e) {
    return send(res, e.kind === 'too_large' ? 413 : 400, { error: 'bad_request', message: e.kind === 'too_large' ? 'Request body too large.' : 'The body is not valid JSON.' }, NO_STORE);
  }
  if (!body || typeof body !== 'object' || typeof body.seal !== 'string') return send(res, 400, { error: 'bad_request', message: 'Send {"seal": <from /api/exam>}.' }, NO_STORE);
  const sealed = questionsFromSeal(body.seal, body.questions);
  if (sealed.error) { const p = sealProblem(sealed.error); return send(res, p.status, p.body, NO_STORE); }
  const t = hourly.take(ip);
  if (!t.ok) return send(res, 429, { error: 'rate_limited', message: `The lookup bot can sit ${PER_HOUR} exams an hour per connection. Try again in ${t.retryAfter} seconds.`, retryAfter: t.retryAfter }, { 'Retry-After': String(t.retryAfter), ...NO_STORE });
  try {
    const out = await lookupBot.run({ exam: { questions: sealed.questions }, cg: cgFor(ip) });
    return send(res, 200, { candidate: { id: lookupBot.id, name: lookupBot.name, description: lookupBot.description }, answers: out.answers, errors: out.meta.errors }, NO_STORE);
  } catch (e) {
    console.error(`sit failed: ${e.message}`);
    return send(res, 502, { error: 'sit_failed', message: 'The lookup bot could not finish. Try again in a minute.' }, NO_STORE);
  }
}
