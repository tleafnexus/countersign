'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');
const { start, person, PASSWORD, DAY } = require('./helpers');
const { checkKey } = require('../server/keys');
const { load } = require('../server/config');
const { create } = require('../server/app');

const privateHalf = text => /<code id="key">([\w-]{43})<\/code>/.exec(text)[1];
const setUp = async t => {
  const s = await start(t);
  await s.signIn();
  const r = await s.adminPost('/products', { code: 'pact', name: 'PACT', prefix: 'PACT1' });
  return { ...s, spare: privateHalf(r.text) };
};
const check = (s, key) => checkKey(key, { prefix: 'PACT1', product: 'pact', publicKeys: s.core.publicKeys('pact') });

test('the admin page needs the password, and refuses forms from other sites', async t => {
  const s = await start(t);
  for (const p of ['/', '/registrations.csv', '/products', '/system']) { const r = await s.adminGet(p); assert.equal(r.status, 302 + 1, p); assert.equal(r.text.includes('Registrations'), false); }
  assert.equal((await s.form(`${s.admin}/sign-in`, { password: 'wrong' })).status, 401);
  assert.equal((await s.form(`${s.admin}/sign-in`, { password: PASSWORD }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(`${s.admin}/`, { redirect: 'manual', headers: { cookie: `countersign_admin=${Date.now() + 1e9}.forged` } })).status, 303);
  assert.equal((await s.form(`${s.admin}/sign-in`, { password: PASSWORD }, { origin: 'null' })).status, 403);
  // With no-referrer, browsers send "Origin: null" from the admin page itself and nobody could sign in over HTTP.
  assert.equal((await fetch(`${s.admin}/sign-in`)).headers.get('referrer-policy'), 'same-origin');
  assert.equal((await s.form(`${s.admin}/sign-in`, { password: PASSWORD }, { origin: s.admin })).status, 303);
  await s.signIn();
  assert.equal((await s.adminGet('/')).status, 200);
  for (let i = 0; i < 10; i++) await s.form(`${s.admin}/sign-in`, { password: 'wrong' });
  assert.equal((await s.form(`${s.admin}/sign-in`, { password: PASSWORD })).status, 429);
});

test('adding by hand, upgrading, filtering and exporting', async t => {
  const s = await setUp(t);
  const r = await s.adminPost('/registrations/new', person({ product: 'pact', kind: 'registered', employer_type: 'public', notes: '=1+1', send: '1' }));
  assert.equal(r.status, 303);
  await s.adminPost('/registrations/new', person({ product: 'pact', kind: 'lifetime', employer_type: 'nonprofit', entity: 'Food Bank', email: '' }));
  assert.equal((await s.adminPost('/registrations/new', person({ product: 'pact', kind: 'free' }))).status, 400);
  await s.mailer.run(); assert.equal(s.outbox.length, 1);

  const all = await s.adminGet('/'), only = await s.adminGet('/?employer=nonprofit');
  assert.match(all.text, /Example County/); assert.match(all.text, /Food Bank/);
  assert.match(only.text, /Food Bank/); assert.doesNotMatch(only.text, /<td>Example County/);
  assert.equal(s.core.search({ q: 'food' }).length, 1); assert.equal(s.core.search({ q: '%' }).length, 0);
  assert.match((await s.adminGet('/registrations.csv')).text, /"'=1\+1"/);

  const same = await s.adminPost(r.to, person({ kind: 'registered', employer_type: 'private', send: '1' }));
  assert.match(same.to, /saved/, 'a detail that is not in the key makes no new key');
  const up = await s.adminPost(r.to, person({ kind: 'supporter', send: '1' }));
  assert.match(up.to, /reissued/);
  await s.mailer.run();
  assert.equal(check(s, s.keyIn(s.outbox[1].text)).license.kind, 'supporter');
  assert.equal(s.core.licensesOf(1).filter(l => l.current).length, 1);
  await s.adminPost(r.to, person({ kind: 'registered' }));
  assert.equal(s.core.currentLicense(1).key_text, s.keyIn(s.outbox[0].text), 'changing back gives the first key again');
});

test('confirming by hand, when the email never arrives', async t => {
  const s = await setUp(t);
  await s.form(`${s.site}/pact`, person());
  assert.match((await s.adminPost('/registrations/1/confirm')).to, /confirmed/);
  assert.equal(check(s, s.core.currentLicense(1).key_text).valid, true);
  assert.equal((await s.adminPost('/registrations/1/confirm')).status, 400);
});

test('erasing someone keeps only the proof of the license', async t => {
  const s = await setUp(t);
  const id = s.core.addByHand(person({ product: 'pact', kind: 'lifetime', role: 'Clerk', notes: 'met Sample', employer_type: 'public', send: '1' }));
  await s.mailer.run();
  await s.adminPost(`/registrations/${id}/erase`);
  s.db.pragma('wal_checkpoint(TRUNCATE)');
  const file = fs.readFileSync(path.join(s.config.dataDir, 'countersign.sqlite')).toString('latin1');
  for (const gone of ['a.sample@example.gov', 'Sample', 'Clerk']) assert.equal(file.includes(gone), false, gone);
  const r = s.core.search()[0];
  assert.deepEqual([r.code, r.entity, r.kind, r.issued, r.employer_type], ['R-0001', 'Example County', 'lifetime', '2027-02-01', 'public']);
  assert.equal((await s.adminGet(`/registrations/${id}`)).status, 200);
});

test('voiding takes a license out of the lists and stops its key, and can be undone', async t => {
  const s = await setUp(t);
  const id = s.core.addByHand(person({ product: 'pact', kind: 'lifetime', employer_type: 'public' })), key = s.core.currentLicense(id).key_text;
  s.core.addByHand(person({ product: 'pact', kind: 'lifetime', entity: 'Food Bank', email: 'food@example.org' }));
  for (const reason of ['', 'toString']) assert.match((await s.adminPost(`/registrations/${id}/void`, { reason })).text, /Choose a reason\./);
  assert.equal(s.core.counts().total, 2);

  assert.match((await s.adminPost(`/registrations/${id}/void`, { reason: 'program' })).to, /voided/);
  const c = s.core.counts();
  assert.deepEqual([c.total, c.week, c.kind.lifetime, c.product.pact, c.employer.public], [1, 1, 1, 1, undefined]);
  const list = (await s.adminGet('/')).text;
  assert.doesNotMatch(list, /<td>Example County/); assert.match(list, /1 voided registration isn’t shown/);
  assert.match((await s.adminGet('/?status=voided')).text, /<td>Example County[\s\S]*Voided: Wrong program/);
  assert.doesNotMatch((await s.adminGet('/registrations.csv')).text, /Example County/);
  assert.match((await s.adminGet('/registrations.csv?status=voided')).text, /Example County.*"program"/);

  assert.equal((await s.api('keys/latest', { key })).status, 404);
  assert.equal((await s.adminPost(`/registrations/${id}/resend`)).status, 400);
  assert.equal((await s.adminPost(`/registrations/${id}`, person({ kind: 'supporter' }))).status, 400);
  assert.equal((await s.adminPost(`/registrations/${id}/void`, { reason: 'test' })).status, 400);
  await s.form(`${s.site}/lost-key`, { email: 'a.sample@example.gov' });
  await s.mailer.run(); assert.equal(s.outbox.length, 0);
  assert.equal(check(s, key).valid, true, 'a copy that has the key keeps working');

  assert.match((await s.adminPost(`/registrations/${id}/undo-void`)).to, /restored/);
  assert.deepEqual((await s.api('keys/latest', { key })).body, { status: 'current' });
  assert.equal(s.core.counts().total, 2);
  assert.equal((await s.adminPost(`/registrations/${id}/undo-void`)).status, 400);
  assert.deepEqual(s.core.activityOf(id).map(a => a.action), ['void undone', 'license voided', 'registration added']);

  await s.adminPost(`/registrations/${id}/erase`);
  assert.match((await s.adminPost(`/registrations/${id}/void`, { reason: 'test' })).to, /voided/, 'erased details can still be voided');
  assert.match((await s.adminPost(`/registrations/${id}/undo-void`)).to, /restored/);
  assert.equal(s.core.addByHand(person({ product: 'pact', kind: 'lifetime' })), 3, 'IDs carry on');
});

test('voiding stops the confirmation link, the pickup and mail that is still waiting', async t => {
  const s = await setUp(t), pickup_code = 'p'.repeat(43);
  await s.api('registrations', person({ product: 'pact', pickup_code }));
  assert.equal((await s.adminPost('/registrations/1/void', { reason: 'test' })).status, 400, 'an unconfirmed request is deleted instead');
  await s.mailer.run();
  const link = s.site + s.linkIn(s.outbox[0]);
  s.mail.fail = true;
  await s.form(link, {}); await s.mailer.run();
  s.core.voidLicense(1, 'test');
  s.mail.fail = false; s.time.at = new Date(+s.time.at + 3600e3); await s.mailer.run();
  assert.deepEqual(s.outbox.filter(m => /license key/.test(m.subject)), []);
  assert.equal((await s.form(link, {})).status, 404);
  assert.equal((await s.api('registrations/pickup', { pickup_code })).status, 404);
  s.core.undoVoid(1);
  assert.equal((await s.api('registrations/pickup', { pickup_code })).body.status, 'ready');
});

test('a voided license is not reissued when a signing key is stolen, but is when the void is undone', async t => {
  const s = await setUp(t), id = s.core.addByHand(person({ product: 'pact', kind: 'lifetime' }));
  s.core.voidLicense(id, 'duplicate');
  assert.equal(s.core.switchToSpare('pact', s.spare, true).reissued, 0);
  await s.mailer.run(); assert.equal(s.outbox.length, 0);
  assert.match((await s.adminPost(`/registrations/${id}/undo-void`)).to, /renewed/);
  assert.equal(check(s, s.core.currentLicense(id).key_text).license.kid, 'k2');
});

test('a database from the first version is updated in place, after a copy is saved', async t => {
  const s = await setUp(t), id = s.core.addByHand(person({ product: 'pact', kind: 'lifetime' })), key = s.core.currentLicense(id).key_text;
  const dataDir = path.join(s.dir, 'old');
  fs.mkdirSync(dataDir);
  const file = path.join(dataDir, 'countersign.sqlite');
  s.db.prepare('VACUUM INTO ?').run(file);
  const old = new Database(file);
  old.exec('ALTER TABLE registrations DROP COLUMN voided_at; ALTER TABLE registrations DROP COLUMN void_reason'); old.pragma('user_version = 1'); old.close();
  const app = create({ ...s.config, dataDir });
  t.after(() => app.db.close());
  assert.equal(app.core.currentLicense(id).key_text, key);
  assert.equal(app.core.counts().total, 1);
  app.core.voidLicense(id, 'test'); assert.equal(app.core.counts().total, 0);
  assert.ok(fs.readdirSync(s.config.backupDir).some(f => f.startsWith('before-update-1-')));
});

test('a stolen signing key is replaced by the spare, and its keys are reissued', async t => {
  const s = await setUp(t), before = s.core.publicKeys('pact');
  const id = s.core.addByHand(person({ product: 'pact', kind: 'lifetime' })), old = s.core.currentLicense(id).key_text;
  assert.equal((await s.adminPost('/products/pact/switch', { private: 'x'.repeat(43) })).status, 400);
  s.time.at = new Date(+s.time.at + 90 * DAY);
  const r = await s.adminPost('/products/pact/switch', { private: s.spare, stolen: '1' });
  assert.equal(r.status, 200);
  const l = s.core.currentLicense(id).key_text, seen = checkKey(l, { prefix: 'PACT1', product: 'pact', publicKeys: before });
  assert.equal(seen.valid, true, 'copies already installed accept the new key');
  assert.deepEqual([seen.license.kid, seen.license.kind, seen.license.issued], ['k2', 'lifetime', '2027-02-01']);
  assert.deepEqual(Object.keys(s.core.publicKeys('pact')), ['k2', 'k3']);
  assert.equal(check(s, old).valid, false);
  assert.equal((await s.api('keys/latest', { key: old })).body.key, l);
  await s.mailer.run(); assert.equal(s.keyIn(s.outbox[0].text), l);
  assert.equal((await s.adminPost('/products/pact/switch', { private: privateHalf(r.text) })).status, 200, 'the new spare works too');
  assert.deepEqual(Object.keys(s.core.publicKeys('pact')), ['k2', 'k3', 'k4'], 'a key that was only replaced stays accepted');
});

test('losing the secret stops new keys but not the site, and the spare fixes it', async t => {
  const s = await setUp(t);
  s.core.addByHand(person({ product: 'pact', kind: 'lifetime' }));
  const wrong = create(load({ COUNTERSIGN_SECRET: 'z'.repeat(40), ADMIN_PASSWORD: PASSWORD, DATA_DIR: s.config.dataDir, BACKUP_DIR: s.config.backupDir }), { transport: { sendMail: async () => {} } });
  t.after(() => wrong.db.close());
  assert.deepEqual(wrong.core.unreadableKeys(), ['pact']);
  assert.throws(() => wrong.core.addByHand(person({ product: 'pact', kind: 'lifetime' })), /can’t be issued/);
  assert.equal(wrong.core.counts().total, 1, 'nothing half-made is left behind');
  wrong.core.switchToSpare('pact', s.spare, false);
  assert.deepEqual(wrong.core.unreadableKeys(), []);
  assert.ok(wrong.core.addByHand(person({ product: 'pact', kind: 'lifetime' })));
});

test('private keys never touch the disk unencrypted', async t => {
  const s = await setUp(t);
  s.db.pragma('wal_checkpoint(TRUNCATE)');
  assert.equal(fs.readFileSync(path.join(s.config.dataDir, 'countersign.sqlite')).includes(s.spare), false);
  assert.equal(s.db.prepare("SELECT private_key FROM signing_keys WHERE state = 'spare'").get().private_key, null);
});

test('the nightly backup and the Monday summary run once each, and a backup can be restored', async t => {
  const s = await setUp(t);
  s.core.addByHand(person({ product: 'pact', kind: 'lifetime' }));
  assert.equal(s.time.at.getDay(), 1, 'the test starts on a Monday');
  await s.jobs.tick(); await s.jobs.tick();
  assert.equal(s.backups.list().length, 1);
  assert.deepEqual(s.outbox.map(m => m.subject), ['Countersign this week: 1 new']);
  s.time.at = new Date(+s.time.at + DAY);
  await s.jobs.tick();
  assert.equal(s.backups.list().length, 2); assert.equal(s.outbox.length, 1);
  s.time.at = new Date(+s.time.at + 30 * DAY);
  await s.jobs.tick();
  assert.deepEqual(s.backups.list().map(b => b.name.slice(12, 22)), ['2027-03-04', '2027-02-02'], 'backups older than 30 days are deleted');

  s.core.addByHand(person({ product: 'pact', kind: 'lifetime', entity: 'Too late' }));
  const target = path.join(s.dir, 'restored');
  const env = { ...process.env, DATA_DIR: target, BACKUP_DIR: s.config.backupDir }, tool = path.join(__dirname, '..', 'tools', 'restore.js');
  assert.match(String(execFileSync(process.execPath, [tool, s.backups.list()[0].name], { env })), /Restored 1 registrations/);
  assert.match(String(execFileSync(process.execPath, [tool, s.backups.list()[0].name], { env })), /was kept as/);
  const back = create(load({ COUNTERSIGN_SECRET: 's'.repeat(40), ADMIN_PASSWORD: PASSWORD, DATA_DIR: target, BACKUP_DIR: s.config.backupDir }));
  assert.deepEqual(back.core.search().map(r => r.entity), ['Example County']);
  assert.ok(back.core.addByHand(person({ product: 'pact', kind: 'lifetime' })), 'the restored copy can still sign');
  back.db.close();
  fs.writeFileSync(path.join(s.dir, 'broken.sqlite'), 'not a database');
  assert.throws(() => execFileSync(process.execPath, [tool, path.join(s.dir, 'broken.sqlite')], { env, stdio: 'pipe' }));
});

test('every admin page opens', async t => {
  const s = await setUp(t);
  s.core.addByHand(person({ product: 'pact', kind: 'lifetime' }));
  for (const p of ['/', '/registrations/new', '/registrations/1', '/products', '/products/pact', '/mail', '/activity', '/system']) assert.equal((await s.adminGet(p)).status, 200, p);
  for (const p of ['/registrations/99', '/products/none', '/nope']) assert.equal((await s.adminGet(p)).status, 404, p);
});

test('unsafe settings are refused', () => {
  const ok = { COUNTERSIGN_SECRET: 's'.repeat(40), ADMIN_PASSWORD: PASSWORD };
  assert.throws(() => load({ ...ok, COUNTERSIGN_SECRET: 'short' }), /COUNTERSIGN_SECRET/);
  assert.throws(() => load({ ...ok, ADMIN_PASSWORD: '' }), /ADMIN_PASSWORD/);
  assert.throws(() => load({ ...ok, SMTP_HOST: 'mail.example.org' }), /MAIL_FROM/);
});
