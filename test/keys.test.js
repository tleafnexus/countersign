'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const samples = require('./sample-keys.json');
const { checkKey, newPair, pairMatches } = require('../server/keys');

const how = { prefix: samples.prefix, product: samples.product, publicKeys: samples.public_keys };
for (const s of samples.samples) {
  test(`sample key: ${s.name}`, () => {
    const r = checkKey(s.key, how);
    assert.equal(r.valid, s.valid);
    if (s.valid) assert.equal(r.expired, s.expired); else assert.equal(r.reason, s.reason);
  });
}
test('a term key is good through the end of its last day', () => {
  const key = samples.samples.find(s => s.name === 'end date passed').key;
  assert.equal(checkKey(key, { ...how, today: '2020-12-31' }).expired, false);
  assert.equal(checkKey(key, { ...how, today: '2021-01-01' }).expired, true);
});
test('a private half only matches its own public half', () => {
  const a = newPair(), b = newPair();
  assert.equal(pairMatches(a.public, a.private), true);
  assert.equal(pairMatches(a.public, b.private), false);
  assert.equal(pairMatches(a.public, 'nonsense'), false);
});
