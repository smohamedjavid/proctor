import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { upstreamConfig } from '../lib/cg.js';

test('vercel.json sends a strict CSP and no inline script or style is allowed', async () => {
  const v = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const csp = v.headers[0].headers.find((h) => h.key === 'Content-Security-Policy').value;
  assert.match(csp, /default-src 'self'/); assert.match(csp, /script-src 'self'(;|$)/); assert.match(csp, /style-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /unsafe-inline/);
});

test('the pro plan uses the pro host and header; anything else uses demo', () => {
  assert.deepEqual(upstreamConfig({ COINGECKO_PLAN: 'pro' }), { host: 'https://pro-api.coingecko.com/api/v3', header: 'x-cg-pro-api-key' });
  assert.equal(upstreamConfig({}).header, 'x-cg-demo-api-key');
  assert.equal(upstreamConfig({ COINGECKO_PLAN: 'demo' }).host, 'https://api.coingecko.com/api/v3');
});

test('the page ships no inline script and no external resource', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
  assert.doesNotMatch(html, /src="https?:/i);
  for (const m of html.matchAll(/href="(https?:[^"]+)"/g)) assert.match(m[1], /^https:\/\/www\.coingecko\.com\//, "the only external link is the CoinGecko attribution");
  assert.match(html, /Data by CoinGecko API/);
});
