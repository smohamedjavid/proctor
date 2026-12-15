// Small in-memory limiters shared by the handlers. Per server instance; hard-capped so they cannot grow without bound.

export function makeWindowLimiter({ perMinute, maxTracked = 5000 }) {
  const hits = new Map();
  return {
    check(ip, now = Date.now()) {
      const win = Math.floor(now / 60000);
      const h = hits.get(ip);
      if (!h || h.win !== win) {
        hits.delete(ip);
        hits.set(ip, { win, n: 1 });
        while (hits.size > maxTracked) hits.delete(hits.keys().next().value);
        return { ok: true };
      }
      h.n++;
      return h.n > perMinute ? { ok: false, retryAfter: 60 - Math.floor((now % 60000) / 1000) } : { ok: true };
    },
    reset() { hits.clear(); },
    size: () => hits.size,
  };
}

/** Rolling-hour counter per client, for expensive actions (a fresh exam costs about a dozen upstream calls). */
export function makeHourLimiter({ perHour, maxTracked = 5000 }) {
  const calls = new Map();
  return {
    take(ip, now = Date.now()) {
      const list = (calls.get(ip) || []).filter((t) => now - t < 3600000);
      calls.delete(ip);
      if (list.length >= perHour) {
        calls.set(ip, list);
        return { ok: false, retryAfter: Math.max(1, Math.ceil((3600000 - (now - list[0])) / 1000)) };
      }
      list.push(now);
      calls.set(ip, list);
      while (calls.size > maxTracked) calls.delete(calls.keys().next().value);
      return { ok: true };
    },
    reset() { calls.clear(); },
  };
}

/**
 * The caller's address. On Vercel the platform overwrites x-forwarded-for, so its first entry is trusted;
 * anywhere else those headers come from the client, so the socket address is used.
 */
export function clientIp(req) {
  const h = req.headers || {};
  let ip = '';
  if (process.env.VERCEL) {
    const xf = h['x-forwarded-for'];
    ip = (Array.isArray(xf) ? xf[0] : typeof xf === 'string' ? xf : '').split(',')[0].trim() || String(h['x-real-ip'] || '').trim();
  }
  return (ip || (req.socket && req.socket.remoteAddress) || 'unknown').slice(0, 64);
}

export function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

/** The JSON body of a request: already parsed (Vercel, the dev server) or read from the stream. Throws on bad or oversize JSON. */
export async function readJson(req, maxBytes = 64 * 1024) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') return JSON.parse(req.body);
    return req.body;
  }
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > maxBytes) { const e = new Error('too large'); e.kind = 'too_large'; throw e; }
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
}
