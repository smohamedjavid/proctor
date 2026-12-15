import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, keyHash, sealKey, openSeal, SEAL_MAX_AGE_MS } from '../lib/seal.js';

const env = { PROCTOR_SECRET: 'test-secret-one' };
const key = () => ({ version: 1, exam_id: 'abc', generated_at: new Date().toISOString(), answers: [{ id: 'q1', value: 5 }] });

test('canonical JSON ignores key order and is stable', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } }), '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
  assert.equal(keyHash({ a: 1, b: 2 }), keyHash({ b: 2, a: 1 }));
  assert.notEqual(keyHash({ a: 1 }), keyHash({ a: 2 }));
  assert.match(keyHash({}), /^[0-9a-f]{64}$/);
});

test('a seal opens to the same key, and the hash matches', () => {
  const k = key();
  const out = openSeal(sealKey(k, env), { env });
  assert.deepEqual(out.key, k);
  assert.equal(keyHash(out.key), keyHash(k));
});

test('seals differ each time but open the same', () => {
  const k = key();
  const a = sealKey(k, env), b = sealKey(k, env);
  assert.notEqual(a, b);
  assert.deepEqual(openSeal(a, { env }).key, openSeal(b, { env }).key);
});

test('a flipped byte anywhere is rejected', () => {
  const s = sealKey(key(), env);
  const raw = Buffer.from(s, 'base64url');
  for (const i of [0, 13, 30, raw.length - 1]) {
    const bad = Buffer.from(raw); bad[i] ^= 1;
    assert.equal(openSeal(bad.toString('base64url'), { env }).error, 'bad_seal', `byte ${i}`);
  }
  assert.equal(openSeal(s.slice(0, -4), { env }).error, 'bad_seal');
});

test('a seal from another secret, junk, and non-strings are rejected', () => {
  const s = sealKey(key(), env);
  assert.equal(openSeal(s, { env: { PROCTOR_SECRET: 'other' } }).error, 'bad_seal');
  assert.equal(openSeal('not a seal!', { env }).error, 'bad_seal');
  assert.equal(openSeal(12345, { env }).error, 'bad_seal');
  assert.equal(openSeal(undefined, { env }).error, 'bad_seal');
});

test('seals older than 30 minutes expire', () => {
  const k = { ...key(), generated_at: new Date(Date.now() - SEAL_MAX_AGE_MS - 1000).toISOString() };
  assert.equal(openSeal(sealKey(k, env), { env }).error, 'expired');
  const fresh = { ...key(), generated_at: new Date(Date.now() - SEAL_MAX_AGE_MS + 60000).toISOString() };
  assert.ok(openSeal(sealKey(fresh, env), { env }).key);
  assert.equal(openSeal(sealKey(key(), env), { env, now: Date.now() + SEAL_MAX_AGE_MS + 5000 }).error, 'expired');
});
