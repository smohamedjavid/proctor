// POST /api/sample-agent  {id, text, answer_format}  -> {"answer": ...}
// A public sample endpoint for "Examine your own agent": the lookup bot behind the same one-question contract
// an outside agent implements. It exists so anyone can try examine-by-URL without hosting an agent first.
// It answers NOT_FOUND for a question it does not recognise.
import { answerOne } from '../lib/candidates/lookup.js';
import { makeWindowLimiter, clientIp, send, readJson } from '../lib/limits.js';

export const LIMIT_PER_MINUTE = 120; // examine calls arrive from Proctor's own egress, ten per exam
const limiter = makeWindowLimiter({ perMinute: LIMIT_PER_MINUTE });
export const _reset = () => limiter.reset();
const NO_STORE = { 'Cache-Control': 'no-store' };

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed', message: 'Use POST with {"id", "text", "answer_format"}.' }, { Allow: 'POST', ...NO_STORE });
  const rate = limiter.check(clientIp(req));
  if (!rate.ok) return send(res, 429, { error: 'rate_limited', message: `Too many requests. Try again in ${rate.retryAfter} seconds.`, retryAfter: rate.retryAfter }, { 'Retry-After': String(rate.retryAfter), ...NO_STORE });
  let body;
  try { body = await readJson(req, 4096); } catch { return send(res, 400, { error: 'bad_request', message: 'The body is not valid JSON.' }, NO_STORE); }
  if (!body || typeof body !== 'object' || typeof body.text !== 'string' || body.text.length > 1000) {
    return send(res, 400, { error: 'bad_request', message: 'Send {"id", "text", "answer_format"} as JSON.' }, NO_STORE);
  }
  let answer = null;
  try { answer = await answerOne(body.text); } catch { answer = null; }
  if (answer === null || answer === undefined || (typeof answer === 'number' && !Number.isFinite(answer))) answer = 'NOT_FOUND';
  return send(res, 200, { answer }, NO_STORE);
}
