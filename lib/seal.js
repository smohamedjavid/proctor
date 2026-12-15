// Canonical JSON, the key hash, and the sealed key (AES-256-GCM, secret from PROCTOR_SECRET).
import { createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const SEAL_MAX_AGE_MS = 30 * 60 * 1000;

/** JSON with object keys sorted at every level, no whitespace. Same input always gives the same bytes. */
export function canonicalJson(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
}

export const sha256Hex = (s) => createHash('sha256').update(s).digest('hex');
export const keyHash = (key) => sha256Hex(canonicalJson(key));

let devSecret = null;
export function secretBytes(env = process.env) {
  let s = env.PROCTOR_SECRET;
  if (!s) {
    if (!devSecret) {
      devSecret = randomBytes(32).toString('hex');
      console.warn('PROCTOR_SECRET is not set: using a random secret for this process. Seals will not survive a restart or work across serverless instances.');
    }
    s = devSecret;
  }
  return createHash('sha256').update(`proctor-seal-v1:${s}`).digest();
}

/** Encrypt the key. Returns base64url(iv | tag | ciphertext). */
export function sealKey(key, env = process.env) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', secretBytes(env), iv);
  const ct = Buffer.concat([c.update(canonicalJson(key), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url');
}

/** Decrypt a seal. Returns { key } or { error: 'bad_seal' | 'expired' }. A tampered seal fails the GCM tag check. */
export function openSeal(seal, { env = process.env, now = Date.now(), maxAgeMs = SEAL_MAX_AGE_MS } = {}) {
  if (typeof seal !== 'string' || seal.length < 40 || seal.length > 200000 || !/^[A-Za-z0-9_-]+$/.test(seal)) return { error: 'bad_seal' };
  let key;
  try {
    const raw = Buffer.from(seal, 'base64url');
    const d = createDecipheriv('aes-256-gcm', secretBytes(env), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    key = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
  } catch { return { error: 'bad_seal' }; }
  const at = Date.parse(key && key.generated_at);
  if (!Number.isFinite(at)) return { error: 'bad_seal' };
  if (now - at > maxAgeMs || at - now > 5 * 60 * 1000) return { error: 'expired' };
  return { key };
}
