'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { load } = require('../server/config');
const { create } = require('../server/app');

const PASSWORD = 'correct horse battery';
// A whole Countersign in a temporary folder, with a clock the test can move and mail kept in a list.
async function start(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'countersign-'));
  const config = load({ COUNTERSIGN_SECRET: 's'.repeat(40), ADMIN_PASSWORD: PASSWORD, ADMIN_EMAIL: 'owner@example.org', MAIL_FROM: 'keys@example.org', DATA_DIR: path.join(dir, 'data'), BACKUP_DIR: path.join(dir, 'backups'), PUBLIC_URL: 'https://keys.example.org', ...env });
  const time = { at: new Date(2027, 1, 1, 12) }, outbox = [], mail = { fail: false };
  const transport = { sendMail: async m => { if (mail.fail) throw new Error('mail server is down'); outbox.push(m); } };
  const app = create(config, { clock: () => new Date(time.at), transport });
  const servers = await Promise.all([app.publicApp, app.adminApp].map(a => new Promise(r => { const s = a.listen(0, '127.0.0.1', () => r(s)); })));
  const [site, admin] = servers.map(s => `http://127.0.0.1:${s.address().port}`);
  t.after(async () => {
    await Promise.all(servers.map(s => new Promise(r => { s.close(r); s.closeAllConnections(); })));
    await app.mailer.run(); app.db.close(); fs.rmSync(dir, { recursive: true, force: true });
  });
  const form = (url, data, headers = {}) => fetch(url, { method: 'POST', redirect: 'manual', headers, body: new URLSearchParams(data) });
  const api = async (what, data) => { const r = await fetch(`${site}/api/v1/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }); return { status: r.status, headers: r.headers, body: await r.json() }; };
  let cookie = '';
  const signIn = async () => { const r = await form(`${admin}/sign-in`, { password: PASSWORD }); cookie = r.headers.get('set-cookie').split(';')[0]; };
  const adminGet = async p => { const r = await fetch(admin + p, { headers: { cookie }, redirect: 'manual' }); return { status: r.status, text: await r.text() }; };
  const adminPost = async (p, data = {}) => { const r = await form(admin + p, data, { cookie }); return { status: r.status, to: r.headers.get('location'), text: await r.text() }; };
  return { ...app, config, dir, time, outbox, mail, site, admin, form, api, signIn, adminGet, adminPost, linkIn: m => /https:\/\/keys\.example\.org(\/confirm\/\S+)/.exec(m.text)[1], keyIn: text => /[A-Z0-9]+\.[\w-]{50,}\.[\w-]{86}/.exec(text)[0] };
}
const person = extra => ({ entity: 'Example County', contact: 'A. Sample', email: 'a.sample@example.gov', ...extra });
const HOUR = 3600e3, DAY = 24 * HOUR;
module.exports = { start, person, PASSWORD, HOUR, DAY };
