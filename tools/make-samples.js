'use strict';
// Makes test/sample-keys.json, the keys every licensed program tests itself against. The signing pairs are
// thrown away afterwards, so run this only to change the samples, and never put these public keys in a release.
const fs = require('fs');
const path = require('path');
const { newPair, signKey } = require('../server/keys');

const pairs = { t1: newPair(), t2: newPair(), t3: newPair() };
const license = extra => ({ v: 1, product: 'pact', kid: 't1', id: 'R-0001', entity: 'Example County', contact: 'A. Sample', kind: 'registered', issued: '2027-02-01', ...extra });
const key = (extra, prefix = 'PACT1') => { const p = license(extra); return signKey(prefix, p, pairs[p.kid]); };
const plain = key({}), [prefix, payload, signature] = plain.split('.');
const swap = (s, i) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
const yes = (name, k, more = {}) => ({ name, key: k, valid: true, expired: false, ...more });
const no = (name, k, reason) => ({ name, key: k, valid: false, reason });

const samples = [
  yes('registered', plain),
  yes('supporter', key({ kind: 'supporter' })),
  yes('lifetime, with accented letters', key({ kind: 'lifetime', entity: 'Doña Ana County', contact: 'José Muñoz' })),
  yes('split across lines with extra spaces', `  ${plain.slice(0, 76)}\r\n${plain.slice(76, 152)} \n\t${plain.slice(152)}\n`),
  yes('a field no program knows', key({ seats: 5 })),
  yes('a kind no program knows', key({ kind: 'founder' })),
  yes('signed with the spare key', key({ kid: 't2' })),
  yes('end date far ahead', key({ kind: 'term', expires: '2999-12-31' })),
  yes('end date passed', key({ kind: 'term', issued: '2020-01-01', expires: '2020-12-31' }), { expired: true }),
  no('one character of the payload changed', `${prefix}.${swap(payload, 60)}.${signature}`, 'damaged'),
  no('one character of the signature changed', `${prefix}.${payload}.${swap(signature, 10)}`, 'damaged'),
  no('details changed without signing again', `${prefix}.${Buffer.from(JSON.stringify(license({ kind: 'lifetime' }))).toString('base64url')}.${signature}`, 'damaged'),
  no('end cut off', plain.slice(0, -10), 'damaged'),
  no('contact missing', key({ contact: undefined }), 'damaged'),
  no('unknown format number', key({ v: 2 }), 'version'),
  no('unknown signing key', key({ kid: 't3' }), 'version'),
  no('another program', key({ product: 'bargainflow' }, 'BARGAINFLOW1'), 'product'),
  no('another program, with this prefix', key({ product: 'bargainflow' }), 'product'),
  no('not a key at all', 'hello', 'damaged'),
];
const out = {
  about: 'Sample keys for testing a program against docs/connection-standard.md. Never ship these public keys.',
  prefix: 'PACT1', product: 'pact', public_keys: { t1: pairs.t1.public, t2: pairs.t2.public }, samples,
};
fs.writeFileSync(path.join(__dirname, '..', 'test', 'sample-keys.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(`Wrote ${samples.length} samples.`);
