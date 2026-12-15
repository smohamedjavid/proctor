// GET /api/exam  -> a fresh exam: questions, key_hash (sha256 of the answer key) and seal (the key, encrypted).
// The exam is cached for 10 minutes. ?fresh=1 builds a new one (limited per client, it costs about a dozen data calls).
import { generateExam, sealedExam } from '../lib/exam.js';
import { makeWindowLimiter, makeHourLimiter, clientIp, send } from '../lib/limits.js';

export const CACHE_MS = 10 * 60 * 1000;
export const LIMIT_PER_MINUTE = 20;
export const FRESH_PER_HOUR = 5;
const limiter = makeWindowLimiter({ perMinute: LIMIT_PER_MINUTE });
const fresh = makeHourLimiter({ perHour: FRESH_PER_HOUR });
let cached = null; // { at, payload }
let inflight = null;
export const _reset = () => { cached = null; inflight = null; limiter.reset(); fresh.reset(); };
export const _setGenerator = (fn) => { generator = fn; };
let generator = async () => sealedExam(await generateExam());

export default async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed', message: 'Use GET.' }, { Allow: 'GET', 'Cache-Control': 'no-store' });
  const ip = clientIp(req);
  const rate = limiter.check(ip);
  if (!rate.ok) return send(res, 429, { error: 'rate_limited', message: `Too many requests. Try again in ${rate.retryAfter} seconds.`, retryAfter: rate.retryAfter }, { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' });

  const query = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  const wantFresh = query.fresh === '1' || query.fresh === 'true';
  if (wantFresh) {
    const t = fresh.take(ip);
    if (!t.ok) return send(res, 429, { error: 'rate_limited', message: `Fresh exams are limited to ${FRESH_PER_HOUR} an hour per connection. Try again in ${t.retryAfter} seconds, or take the cached exam.`, retryAfter: t.retryAfter }, { 'Retry-After': String(t.retryAfter), 'Cache-Control': 'no-store' });
  }
  try {
    if (!wantFresh && cached && Date.now() - cached.at < CACHE_MS) return send(res, 200, cached.payload, { 'Cache-Control': 'no-store', 'X-Cache': 'hit' });
    if (!inflight) inflight = generator().finally(() => { inflight = null; });
    const payload = await inflight;
    cached = { at: Date.now(), payload };
    return send(res, 200, payload, { 'Cache-Control': 'no-store', 'X-Cache': 'miss' });
  } catch (e) {
    console.error(`exam generation failed: ${e.message}`);
    const busy = /busy|limiting|allowance/i.test(e.message);
    return send(res, busy ? 503 : 502, { error: 'exam_unavailable', message: 'Could not build an exam from live data right now. Try again in a minute.' }, { 'Cache-Control': 'no-store', 'Retry-After': '60' });
  }
}
