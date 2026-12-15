// CoinGecko access. One allowlist, used by three callers: the public proxy (api/cg.js), exam generation, and the
// "Claude with CoinGecko tools" candidate. The key stays on the server (process.env.COINGECKO_API_KEY).
// COINGECKO_PLAN=pro uses pro-api.coingecko.com with x-cg-pro-api-key; anything else uses the demo host.

const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const COIN_ID = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const PAGE = (max) => (v) => /^\d{1,2}$/.test(v) && Number(v) >= 1 && Number(v) <= max;
const TERM = (v) => v.length >= 1 && v.length <= 64 && /^[\p{L}\p{M}\p{N} ._$-]+$/u.test(v);
const IDS = (v) => v.length <= 400 && v.split(',').length <= 50 && v.split(',').every((x) => COIN_ID.test(x));
const NUM = (min, max) => (v) => /^\d{1,7}(\.\d{1,4})?$/.test(v) && Number(v) >= min && Number(v) <= max;
const ONE_OF = (...opts) => (v) => opts.includes(v);

// Each entry: exact path pattern, accepted query parameters (each with a check), parameters forced to a fixed value,
// and how long an answer may be reused (seconds).
export const ALLOWLIST = [
  { name: 'simple-price', re: /^\/simple\/price$/, check: () => true, params: { ids: IDS, include_24hr_change: ONE_OF('true', 'false'), include_market_cap: ONE_OF('true', 'false') }, required: ['ids'], fixed: { vs_currencies: 'usd' }, ttl: 30 },
  { name: 'search', re: /^\/search$/, check: () => true, params: { query: TERM }, required: ['query'], ttl: 300 },
  { name: 'trending', re: /^\/search\/trending$/, check: () => true, params: {}, ttl: 120 },
  { name: 'markets', re: /^\/coins\/markets$/, check: () => true, params: { ids: IDS, order: ONE_OF('market_cap_desc', 'volume_desc'), per_page: (v) => /^\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 250, page: PAGE(4) }, fixed: { vs_currency: 'usd' }, ttl: 60 },
  { name: 'token', re: /^\/onchain\/networks\/solana\/tokens\/([^/]+)$/, check: (m) => MINT.test(m[1]), params: {}, ttl: 120 },
  { name: 'token-info', re: /^\/onchain\/networks\/solana\/tokens\/([^/]+)\/info$/, check: (m) => MINT.test(m[1]), params: {}, ttl: 600 },
  { name: 'token-pools', re: /^\/onchain\/networks\/solana\/tokens\/([^/]+)\/pools$/, check: (m) => MINT.test(m[1]), params: { page: PAGE(10) }, ttl: 120 },
  { name: 'pool', re: /^\/onchain\/networks\/solana\/pools\/([^/]+)$/, check: (m) => MINT.test(m[1]), params: {}, ttl: 60 },
  { name: 'pool-filter', re: /^\/onchain\/pools\/megafilter$/, check: () => true, params: { reserve_in_usd_min: NUM(0, 1e7), reserve_in_usd_max: NUM(0, 1e9), h24_volume_usd_max: NUM(0, 1e9), pool_created_hour_min: NUM(0, 100000), sort: ONE_OF('pool_created_at_desc', 'h24_volume_usd_desc', 'reserve_in_usd_desc'), page: PAGE(5) }, fixed: { networks: 'solana' }, ttl: 120 },
];

/** Check a request against the allowlist. Returns { path, qs, ttl, name } or { error, status, message }. */
export function resolve(path, query) {
  if (typeof path !== 'string' || path.length > 200 || !path.startsWith('/')) return { status: 400, error: 'bad_request', message: 'Missing or malformed path.' };
  for (const rule of ALLOWLIST) {
    const m = rule.re.exec(path);
    if (!m) continue;
    if (!rule.check(m)) return { status: 400, error: 'bad_request', message: 'That does not look like a valid address or id.' };
    const out = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) {
      if (k === 'path') continue;
      const val = Array.isArray(v) ? v[0] : typeof v === 'number' ? String(v) : v;
      const ok = Object.hasOwn(rule.params, k) ? rule.params[k] : null;
      if (!ok || typeof val !== 'string' || !ok(val)) return { status: 400, error: 'bad_request', message: `The parameter "${k}" is not allowed or not valid here.` };
      out.set(k, val);
    }
    for (const r of rule.required || []) if (!out.has(r)) return { status: 400, error: 'bad_request', message: `The parameter "${r}" is required.` };
    for (const [k, v] of Object.entries(rule.fixed || {})) out.set(k, v);
    out.sort();
    const qs = out.toString();
    return { path, qs, ttl: rule.ttl, name: rule.name, endpoint: `${path}${qs ? `?${qs}` : ''}` };
  }
  return { status: 404, error: 'not_allowed', message: 'That path is not available through this proxy.' };
}

export function upstreamConfig(env = process.env) {
  const pro = env.COINGECKO_PLAN === 'pro';
  return { host: pro ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3', header: pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key' };
}

// ---- hourly breaker on upstream calls (all callers), so cache-busting cannot burn the monthly budget
const budgetCalls = [];
export const DEFAULT_HOURLY_LIMIT = 1500;
export const BUSY_MESSAGE = 'This site has used its data allowance for the hour. Try again later.';
export function takeUpstreamBudget(now = Date.now()) {
  const env = Number(process.env.UPSTREAM_HOURLY_LIMIT);
  const limit = Number.isFinite(env) && env >= 1 ? Math.floor(env) : DEFAULT_HOURLY_LIMIT;
  while (budgetCalls.length && now - budgetCalls[0] >= 3600000) budgetCalls.shift();
  if (budgetCalls.length >= limit) return Math.max(1, Math.ceil((3600000 - (now - budgetCalls[budgetCalls.length - limit])) / 1000));
  budgetCalls.push(now);
  return 0;
}

// ---- per-client share of the budget, for the public proxy only
const clientCalls = new Map();
export const DEFAULT_CLIENT_HOURLY_LIMIT = 240;
export const MAX_CLIENTS = 5000;
export const CLIENT_BUSY_MESSAGE = 'Too many requests from your connection this hour. Try again later.';
const envLimit = (name, d) => { const v = Number(process.env[name]); return Number.isFinite(v) && v >= 1 ? Math.floor(v) : d; };
export function takeUpstream(ip, now = Date.now()) {
  const limit = envLimit('UPSTREAM_CLIENT_HOURLY_LIMIT', DEFAULT_CLIENT_HOURLY_LIMIT);
  const key = String(ip || 'unknown');
  const list = (clientCalls.get(key) || []).filter((t) => now - t < 3600000);
  clientCalls.delete(key);
  if (list.length >= limit) {
    clientCalls.set(key, list);
    return { status: 429, wait: Math.max(1, Math.ceil((3600000 - (now - list[list.length - limit])) / 1000)) };
  }
  const wait = takeUpstreamBudget(now);
  if (wait) { if (list.length) clientCalls.set(key, list); return { status: 503, wait }; }
  list.push(now);
  clientCalls.set(key, list);
  while (clientCalls.size > MAX_CLIENTS) clientCalls.delete(clientCalls.keys().next().value);
  return null;
}

// ---- response cache (per instance)
const cache = new Map();
const MAX_CACHE = 400;
export function remember(endpoint, status, body) {
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(endpoint, { at: Date.now(), status, body });
}
export const recall = (endpoint, ttl) => { const h = cache.get(endpoint); return h && Date.now() - h.at < ttl * 1000 ? h : null; };
export function _resetForTests() { cache.clear(); budgetCalls.length = 0; clientCalls.clear(); }

export class CgError extends Error {
  constructor(status, kind, message) { super(message); this.status = status; this.kind = kind; }
}

/**
 * Fetch one allowlisted CoinGecko endpoint, with the key. Returns { body (parsed), endpoint, fetched_at }.
 * Throws CgError. Used by exam generation and the Claude tool candidate (server side only).
 */
export async function cgGet(path, query = {}, { fetchImpl = fetch, env = process.env, ip = null } = {}) {
  const r = resolve(path, query);
  if (r.error) throw new CgError(r.status, r.error, r.message);
  const hit = recall(r.endpoint, r.ttl);
  if (hit && hit.status === 200) return { body: JSON.parse(hit.body), endpoint: r.endpoint, fetched_at: new Date(hit.at).toISOString(), cached: true };
  const key = env.COINGECKO_API_KEY;
  if (!key) throw new CgError(500, 'not_configured', 'This server has no CoinGecko key set.');
  const refused = ip ? takeUpstream(ip) : takeUpstreamBudget() ? { status: 503 } : null;
  if (refused) throw new CgError(refused.status, 'upstream_busy', BUSY_MESSAGE);
  const cfg = upstreamConfig(env);
  let up;
  try {
    up = await fetchImpl(`${cfg.host}${r.endpoint}`, { headers: { [cfg.header]: key, accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    const timeout = e && (e.name === 'TimeoutError' || e.name === 'AbortError');
    throw new CgError(timeout ? 504 : 502, timeout ? 'upstream_timeout' : 'upstream_unreachable', timeout ? 'CoinGecko took too long to answer.' : 'Could not reach CoinGecko.');
  }
  if (up.status === 404) throw new CgError(404, 'not_found', 'CoinGecko has no record of that.');
  if (up.status === 429) throw new CgError(503, 'upstream_busy', 'CoinGecko is limiting requests right now.');
  if (!up.ok) throw new CgError(502, 'upstream_error', `CoinGecko answered with an error (${up.status}).`);
  const text = await up.text();
  let body;
  try { body = JSON.parse(text); } catch { throw new CgError(502, 'upstream_error', 'CoinGecko sent something unreadable.'); }
  remember(r.endpoint, 200, text);
  return { body, endpoint: r.endpoint, fetched_at: new Date().toISOString(), cached: false };
}
