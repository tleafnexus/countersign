'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { start, person, HOUR, DAY } = require('./helpers');
const { checkKey } = require('../server/keys');

const setUp = async (t, env) => { const s = await start(t, env); s.core.createProduct({ code: 'pact', name: 'PACT', prefix: 'PACT1' }); return s; };
const check = (s, key) => checkKey(key, { prefix: 'PACT1', product: 'pact', publicKeys: s.core.publicKeys('pact') });

test('registering on the website, from form to key', async t => {
  const s = await setUp(t);
  assert.match(await (await fetch(`${s.site}/`)).text(), /href="\/pact"/);
  assert.match(await (await fetch(`${s.site}/pact`)).text(), /Non-profit/);
  const r = await s.form(`${s.site}/pact`, person({ employer_type: 'public', role: 'Clerk' }));
  assert.equal(r.status, 200);
  await s.mailer.run();
  assert.equal(s.outbox.length, 1);
  assert.doesNotMatch(s.outbox[0].text, /Example County|Sample/, 'nothing typed on the form reaches an unconfirmed address');
  const link = s.site + s.linkIn(s.outbox[0]);

  assert.match(await (await fetch(link)).text(), /Confirm and get my key/);
  assert.equal(s.core.counts().total, 0, 'opening the link issues nothing');
  const done = await (await s.form(link, {})).text(), key = s.keyIn(done);
  const l = check(s, key);
  assert.equal(l.valid, true);
  assert.deepEqual(l.license, { v: 1, product: 'pact', kid: 'k1', id: 'R-0001', entity: 'Example County', contact: 'A. Sample', kind: 'registered', issued: '2027-02-01' });
  assert.equal(s.keyIn(await (await s.form(link, {})).text()), key, 'pressing twice shows the same key');
  await s.mailer.run();
  assert.deepEqual(s.outbox.slice(1).map(m => m.to.address), ['a.sample@example.gov', 'owner@example.org']);
  assert.equal(s.keyIn(s.outbox[1].text), key);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM mail WHERE body IS NOT NULL').get().n, 0, 'the text of sent mail is not kept');
});

test('a form with mistakes says so and keeps the answers', async t => {
  const s = await setUp(t);
  const r = await s.form(`${s.site}/pact`, { entity: '<b>Us</b>', contact: '', email: 'nope', employer_type: 'secret' }), text = await r.text();
  assert.equal(r.status, 400);
  assert.match(text, /Enter a contact name/); assert.match(text, /Enter an email address/); assert.match(text, /Choose public, private or nonprofit/);
  assert.match(text, /&lt;b&gt;Us/); assert.doesNotMatch(text, /<b>Us/);
  assert.equal(s.core.counts().pending, 0);
});

test('links expire after 72 hours and old requests are deleted after 30 days', async t => {
  const s = await setUp(t);
  await s.form(`${s.site}/pact`, person()); await s.mailer.run();
  const link = s.site + s.linkIn(s.outbox[0]);
  s.time.at = new Date(+s.time.at + 73 * HOUR);
  assert.equal((await fetch(link)).status, 404);
  assert.equal((await s.form(link, {})).status, 404);
  s.core.cleanUp(); assert.equal(s.core.counts().pending, 1);
  s.time.at = new Date(+s.time.at + 30 * DAY);
  s.core.cleanUp(); assert.equal(s.core.counts().pending, 0);
});

test('bots and floods', async t => {
  const s = await setUp(t);
  assert.equal((await s.form(`${s.site}/pact`, person({ website: 'http://spam' }))).status, 200);
  assert.equal(s.core.counts().pending, 0);
  for (let i = 0; i < 3; i++) assert.equal((await s.form(`${s.site}/pact`, person())).status, 200);
  assert.equal((await s.form(`${s.site}/pact`, person())).status, 429, 'one address gets three confirmation emails a day');
  for (let i = 0; i < 5; i++) await s.form(`${s.site}/pact`, person({ email: `p${i}@example.org` }));
  assert.equal((await s.form(`${s.site}/pact`, person({ email: 'last@example.org' }))).status, 429, 'one visitor gets ten tries an hour');
});

test('a lost key is re-sent, and the page never says who is registered', async t => {
  const s = await setUp(t);
  const id = s.core.addByHand(person({ product: 'pact', kind: 'lifetime' })), key = s.core.currentLicense(id).key_text;
  const known = await (await s.form(`${s.site}/lost-key`, { email: 'A.Sample@Example.gov' })).text();
  const unknown = await (await s.form(`${s.site}/lost-key`, { email: 'nobody@example.org' })).text();
  assert.equal(known, unknown);
  await s.mailer.run();
  assert.equal(s.outbox.length, 1);
  assert.equal(s.keyIn(s.outbox[0].text), key);
});

test('a program registers itself, collects its key and picks up an upgrade', async t => {
  const s = await setUp(t), pickup_code = crypto.randomBytes(32).toString('base64url');
  const bad = await s.api('registrations', person({ product: 'pact', email: '' , pickup_code }));
  assert.equal(bad.status, 400); assert.ok(bad.body.fields.email);
  assert.equal((await s.api('registrations', person({ product: 'nope', pickup_code }))).status, 404);
  assert.equal((await s.api('registrations', person({ product: 'pact', pickup_code: 'short' }))).status, 400);
  const r = await s.api('registrations', person({ product: 'pact', pickup_code, employer_type: 'nonprofit' }));
  assert.equal(r.status, 202);
  assert.deepEqual((await s.api('registrations/pickup', { pickup_code })).body, { status: 'pending' });
  await s.mailer.run();
  await s.form(s.site + s.linkIn(s.outbox[0]), {});
  const got = await s.api('registrations/pickup', { pickup_code });
  assert.equal(got.body.status, 'ready'); assert.equal(check(s, got.body.key).valid, true);
  assert.deepEqual((await s.api('keys/latest', { key: got.body.key })).body, { status: 'current' });

  s.time.at = new Date(+s.time.at + 400 * DAY);
  const reg = s.core.search()[0];
  assert.equal(reg.employer_type, 'nonprofit');
  s.core.edit(reg.id, { ...reg, kind: 'lifetime' });
  const up = await s.api('keys/latest', { key: got.body.key });
  assert.equal(up.body.status, 'updated');
  const l = check(s, up.body.key).license;
  assert.equal(l.kind, 'lifetime'); assert.equal(l.id, 'R-0001'); assert.equal(l.issued, '2027-02-01', 'the first issue date stays');
  assert.equal('employer_type' in l, false); assert.equal(JSON.stringify(l).includes('@'), false);
  assert.equal((await s.api('registrations/pickup', { pickup_code })).status, 404, 'a pickup code stops working after 7 days');
  assert.equal((await s.api('keys/latest', { key: 'PACT1.x.y' })).status, 404);
  assert.equal((await fetch(`${s.site}/api/v1/keys/latest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' })).status, 400);
});

test('mail that fails is kept and tried again, and the daily limit holds the rest back', async t => {
  const s = await setUp(t, { MAIL_DAILY_LIMIT: '2' });
  s.mail.fail = true;
  await s.form(`${s.site}/pact`, person()); await s.mailer.run();
  assert.equal(s.mailer.waiting(), 1); assert.match(s.mailer.recent()[0].last_error, /down/);
  s.mail.fail = false;
  await s.mailer.run(); assert.equal(s.outbox.length, 0, 'it waits before trying again');
  s.time.at = new Date(+s.time.at + 2 * 60e3);
  await s.mailer.run(); assert.equal(s.outbox.length, 1);
  await s.form(`${s.site}/pact`, person({ email: 'b@example.org' })); await s.form(`${s.site}/pact`, person({ email: 'c@example.org' }));
  await s.mailer.run(); assert.equal(s.outbox.length, 2);
  s.time.at = new Date(+s.time.at + 25 * HOUR);
  await s.mailer.run(); assert.equal(s.outbox.length, 3);
});

test('nothing private is served, and the admin page is not on the public site', async t => {
  const s = await setUp(t);
  for (const p of ['/sign-in', '/registrations.csv', '/assets/../server/core.js', '/assets/..%2fpackage.json', '/system']) assert.equal((await fetch(s.site + p)).status, 404, p);
  const r = await fetch(`${s.site}/pact`);
  assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(await (await fetch(`${s.site}/healthz`)).text(), 'ok');
});
