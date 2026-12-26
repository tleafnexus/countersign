'use strict';
// Sends what core.js has queued, one message at a time. A message that fails is tried again, less and less
// often, for about three days. The text of a sent message is deleted, since it holds a key or a private link.
const nodemailer = require('nodemailer');

const MINUTE = 60e3;
const WAITS = [1, 5, 30, 120, 360, 720, 1440, 1440].map(m => m * MINUTE);

function createMailer(core, { transport } = {}) {
  const { db, config } = core, m = config.mail;
  const configured = !!(transport || m.host);
  const sender = transport || (m.host ? nodemailer.createTransport({
    host: m.host, port: m.port, secure: m.port === 465, requireTLS: !!m.user && m.port !== 465,
    auth: m.user ? { user: m.user, pass: m.pass } : undefined,
    connectionTimeout: 15e3, greetingTimeout: 15e3, socketTimeout: 30e3,
  }) : null);
  let busy = null;

  const sentToday = () => db.prepare('SELECT COUNT(*) n FROM mail WHERE sent_at > ?').get(core.later(-1440 * MINUTE)).n;

  async function sendDue() {
    let sent = 0;
    while (sentToday() < m.dailyLimit) {
      const row = db.prepare("SELECT * FROM mail WHERE sent_at IS NULL AND next_try <= ? ORDER BY type = 'summary', type = 'notice', id LIMIT 1").get(core.now());
      if (!row) break;
      try {
        await sender.sendMail({ from: m.from, to: { name: '', address: row.recipient }, subject: row.subject, text: row.body });
        db.prepare('UPDATE mail SET sent_at = ?, next_try = NULL, body = NULL, last_error = NULL, tries = tries + 1 WHERE id = ?').run(core.now(), row.id);
        sent++;
      } catch (e) {
        const wait = WAITS[row.tries];
        db.prepare('UPDATE mail SET tries = tries + 1, next_try = ?, last_error = ?, body = CASE WHEN ? IS NULL THEN NULL ELSE body END WHERE id = ?')
          .run(wait ? core.later(wait) : null, String(e.message).slice(0, 300), wait ?? null, row.id);
      }
    }
    return sent;
  }
  // Only one round runs at a time; asking again while one runs waits for that one.
  function run() {
    if (!configured) return Promise.resolve(0);
    busy ??= sendDue().finally(() => { busy = null; });
    return busy;
  }

  const waiting = () => db.prepare('SELECT COUNT(*) n FROM mail WHERE sent_at IS NULL AND next_try IS NOT NULL').get().n;
  const failed = () => db.prepare('SELECT COUNT(*) n FROM mail WHERE sent_at IS NULL AND next_try IS NULL').get().n;
  const recent = () => db.prepare('SELECT id, type, recipient, subject, created_at, sent_at, tries, next_try, last_error FROM mail ORDER BY id DESC LIMIT 200').all();
  return { configured, run, waiting, failed, recent, sentToday };
}

module.exports = { createMailer };
