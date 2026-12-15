import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson as serverCanon, keyHash } from '../lib/seal.js';
import { canonicalJson as pageCanon, sha256Hex } from '../public/js/canon.js';

test('the page and the server canonicalise and hash a key identically', async () => {
  const key = { version: 1, answers: [{ id: 'q1', value: 55.7, trap: null, text: 'café "quoted"', source: { z: 1, a: [1, 2, { y: true, b: null }] } }], exam_id: 'x' };
  assert.equal(pageCanon(key), serverCanon(key));
  assert.equal(await sha256Hex(pageCanon(key)), keyHash(key));
  assert.equal(createHash('sha256').update(pageCanon(key)).digest('hex'), keyHash(key));
});
