// Outbound guard for "examine any agent by URL". Proctor POSTs to a URL a stranger typed, so it must not become a
// way to reach private networks. Rules: https only, port 443, no credentials in the URL, every address the name
// resolves to must be public, the connection is pinned to the address that was checked (no second DNS lookup),
// redirects are never followed, the response is capped, and the wait is bounded.
import dns from 'node:dns/promises';
import net from 'node:net';
import https from 'node:https';

export class GuardError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const BLOCKED = new net.BlockList();
for (const [a, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCKED.addSubnet(a, bits, 'ipv4');
for (const [a, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) BLOCKED.addSubnet(a, bits, 'ipv6');
// Only global unicast IPv6 is ever allowed. This also refuses IPv4-compatible (::/96), local-use NAT64
// (64:ff9b:1::/48) and any other embedded-IPv4 form outside 2000::/3.
const GLOBAL_V6 = new net.BlockList();
GLOBAL_V6.addSubnet('2000::', 3, 'ipv6');

/** True when the address is loopback, private, link-local, metadata, multicast, reserved or an embedded form of one. */
export function isBlockedAddress(addr) {
  const family = net.isIP(addr);
  if (!family) return true;
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
    if (mapped) return BLOCKED.check(mapped[1], 'ipv4');
    if (/^::ffff:/i.test(addr)) return true; // hex-form mapped address: refuse rather than parse
    if (!GLOBAL_V6.check(addr, 'ipv6')) return true;
  }
  return BLOCKED.check(addr, family === 4 ? 'ipv4' : 'ipv6');
}

/**
 * Validate the URL and resolve it. Returns { url, host, address, family }. Throws GuardError.
 * `lookup` can be replaced in tests: (host, {all:true}) -> [{address, family}].
 */
export async function resolvePublic(input, { lookup = (h) => dns.lookup(h, { all: true, verbatim: true }) } = {}) {
  let url;
  try { url = new URL(String(input).trim()); } catch { throw new GuardError('bad_url', 'That is not a valid URL.'); }
  if (url.protocol !== 'https:') throw new GuardError('not_https', 'The endpoint must start with https://.');
  if (url.username || url.password) throw new GuardError('bad_url', 'Remove the user name and password from the URL.');
  if (url.port && url.port !== '443') throw new GuardError('bad_port', 'Only port 443 is allowed.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || host.length > 253) throw new GuardError('bad_url', 'That is not a valid URL.');
  let addrs;
  if (net.isIP(host)) addrs = [{ address: host, family: net.isIP(host) }];
  else {
    try { addrs = await lookup(host); } catch { throw new GuardError('unresolved', 'Could not find that host.'); }
  }
  if (!Array.isArray(addrs) || !addrs.length) throw new GuardError('unresolved', 'Could not find that host.');
  for (const a of addrs) {
    if (isBlockedAddress(a.address)) throw new GuardError('blocked_address', 'That host resolves to a private or reserved address, which Proctor will not call.');
  }
  return { url, host, address: addrs[0].address, family: addrs[0].family || net.isIP(addrs[0].address) };
}

/**
 * POST JSON to a resolved target. The socket connects to the checked address, never a fresh lookup.
 * 3xx is an error (no redirects). More than maxBytes of response is an error. Throws GuardError.
 * `mod` is the transport (node:https; tests pass node:http against a local server).
 */
export function postJson(target, payload, { timeoutMs = 8000, maxBytes = 4096, mod = https } = {}) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(payload));
    let settled = false;
    const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
    const req = mod.request({
      protocol: target.url.protocol, hostname: target.host, port: target.url.port || (mod === https ? 443 : 80),
      path: `${target.url.pathname}${target.url.search}`, method: 'POST', servername: net.isIP(target.host) ? undefined : target.host,
      lookup: (_h, o, cb) => (o && o.all ? cb(null, [{ address: target.address, family: target.family }]) : cb(null, target.address, target.family)),
      headers: { 'content-type': 'application/json', 'content-length': body.length, accept: 'application/json', 'user-agent': 'Proctor-examiner/1.0 (+https://proctor-agent.vercel.app)' },
      agent: false,
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); req.destroy(); return done(reject, new GuardError('redirect', 'The endpoint answered with a redirect. Proctor does not follow redirects; give the final URL.')); }
      if (res.statusCode < 200 || res.statusCode >= 300) { res.resume(); req.destroy(); return done(reject, new GuardError('bad_status', `The endpoint answered HTTP ${res.statusCode}.`)); }
      const chunks = []; let n = 0;
      res.on('data', (c) => {
        n += c.length;
        if (n > maxBytes) { req.destroy(); return done(reject, new GuardError('too_large', `The reply is larger than ${maxBytes} bytes.`)); }
        chunks.push(c);
      });
      res.on('end', () => done(resolve, { status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => done(reject, new GuardError('unreachable', 'The connection dropped.')));
    });
    const timer = setTimeout(() => { req.destroy(); done(reject, new GuardError('timeout', `No reply within ${Math.round(timeoutMs / 1000)} seconds.`)); }, timeoutMs);
    req.on('error', () => done(reject, new GuardError('unreachable', 'Could not connect to the endpoint.')));
    req.end(body);
  });
}

/** Pull the answer out of a reply: {"answer": x}, or a bare JSON value. */
export function parseAnswer(text) {
  let v;
  try { v = JSON.parse(text); } catch { throw new GuardError('bad_reply', 'The reply is not JSON.'); }
  if (v && typeof v === 'object' && !Array.isArray(v)) v = Object.hasOwn(v, 'answer') ? v.answer : undefined;
  if (v === undefined || v === null || (typeof v === 'object') || (typeof v === 'string' && v.length > 200)) throw new GuardError('bad_reply', 'The reply has no usable "answer".');
  return v;
}
