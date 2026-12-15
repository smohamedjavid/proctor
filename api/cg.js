// Public proxy for allowlisted CoinGecko paths:  GET /api/cg?path=/search/trending
// Only exact path patterns on the allowlist go upstream. The key stays on the server.
import { resolve, cgGet, CgError } from '../lib/cg.js';
import { makeWindowLimiter, clientIp, send } from '../lib/limits.js';

export const LIMIT_PER_MINUTE = 60;
const limiter = makeWindowLimiter({ perMinute: LIMIT_PER_MINUTE });
export const _reset = () => limiter.reset();

export default async function handler(req, res) {
  if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed', message: 'Only GET is supported.' }, { Allow: 'GET', 'Cache-Control': 'no-store' });
  const query = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  const path = Array.isArray(query.path) ? query.path[0] : query.path;
  const r = resolve(path, query);
  if (r.error) return send(res, r.status, { error: r.error, message: r.message }, { 'Cache-Control': 'no-store' });
  const ip = clientIp(req);
  const rate = limiter.check(ip);
  if (!rate.ok) return send(res, 429, { error: 'rate_limited', message: `Too many requests from this connection. Try again in ${rate.retryAfter} seconds.`, retryAfter: rate.retryAfter }, { 'Retry-After': String(rate.retryAfter), 'Cache-Control': 'no-store' });
  try {
    const out = await cgGet(path, Object.fromEntries(Object.entries(query).filter(([k]) => k !== 'path')), { ip });
    return send(res, 200, out.body, { 'Cache-Control': `public, s-maxage=${r.ttl}`, 'X-Cache': out.cached ? 'hit' : 'miss' });
  } catch (e) {
    if (!(e instanceof CgError)) return send(res, 500, { error: 'server_error', message: 'Something went wrong on the server.' }, { 'Cache-Control': 'no-store' });
    return send(res, e.status, { error: e.kind, message: e.message }, { 'Cache-Control': 'no-store', ...(e.status === 503 ? { 'Retry-After': '60' } : {}) });
  }
}
