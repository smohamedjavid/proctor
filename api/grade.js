// POST /api/grade  {seal, answers: {q1: ..., q2: ...}}  -> report card, and the revealed answer key.
import { openSeal, keyHash } from '../lib/seal.js';
import { gradeAnswers } from '../lib/grade.js';
import { makeWindowLimiter, clientIp, send, readJson } from '../lib/limits.js';

export const LIMIT_PER_MINUTE = 30;
const limiter = makeWindowLimiter({ perMinute: LIMIT_PER_MINUTE });
export const _reset = () => limiter.reset();

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed', message: 'Use POST with {"seal": ..., "answers": {...}}.' }, { Allow: 'POST', 'Cache-Control': 'no-store' });
  const rate = limiter.check(clientIp(req));
  if (!rate.ok) return send(res, 429, { error: 'rate_limited', message: `Too many requests. Try again in ${rate.retryAfter} seconds.`, retryAfter: rate.retryAfter }, { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' });
  let body;
  try { body = await readJson(req); } catch (e) {
    return send(res, e.kind === 'too_large' ? 413 : 400, { error: 'bad_request', message: e.kind === 'too_large' ? 'Request body too large.' : 'The body is not valid JSON.' }, { 'Cache-Control': 'no-store' });
  }
  if (!body || typeof body !== 'object' || typeof body.seal !== 'string') return send(res, 400, { error: 'bad_request', message: 'Send {"seal": <from /api/exam>, "answers": {"q1": ...}}.' }, { 'Cache-Control': 'no-store' });
  if (!body.answers || typeof body.answers !== 'object' || Array.isArray(body.answers)) return send(res, 400, { error: 'bad_request', message: '"answers" must be an object keyed by question id.' }, { 'Cache-Control': 'no-store' });
  const opened = openSeal(body.seal);
  if (opened.error === 'expired') return send(res, 410, { error: 'seal_expired', message: 'That exam is older than 30 minutes. Fetch a new one from /api/exam.' }, { 'Cache-Control': 'no-store' });
  if (opened.error) return send(res, 400, { error: 'bad_seal', message: 'The seal is not valid. It may be altered, or issued by a server with a different secret.' }, { 'Cache-Control': 'no-store' });
  const key = opened.key;
  return send(res, 200, {
    exam_id: key.exam_id,
    key_hash: keyHash(key),
    report: gradeAnswers(key, body.answers),
    key,
    verify: 'Recompute sha256 over the key above (canonical JSON: object keys sorted, no whitespace) and compare it with the key_hash that /api/exam gave you before you answered.',
  }, { 'Cache-Control': 'no-store' });
}
