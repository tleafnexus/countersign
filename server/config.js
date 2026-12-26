'use strict';
// Settings come from the environment (see .env.example). Anything named X can instead be given as X_FILE,
// the path of a file holding the value, which is how Docker secrets work.
const fs = require('fs');
const path = require('path');

function load(env = process.env) {
  const get = (name, fallback = '') => {
    if (env[name + '_FILE']) return fs.readFileSync(env[name + '_FILE'], 'utf8').trim();
    return (env[name] ?? '').trim() || fallback;
  };
  const num = (name, fallback) => {
    const n = Number(get(name, String(fallback)));
    if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a whole number.`);
    return n;
  };
  const dataDir = path.resolve(get('DATA_DIR', './data'));
  const c = {
    publicPort: num('PUBLIC_PORT', 7229),
    adminPort: num('ADMIN_PORT', 7230),
    publicUrl: get('PUBLIC_URL', 'http://localhost:7229').replace(/\/+$/, ''),
    trustProxy: num('TRUST_PROXY', 0),
    dataDir,
    backupDir: path.resolve(get('BACKUP_DIR', path.join(dataDir, 'backups'))),
    backupKeepDays: Math.max(1, num('BACKUP_KEEP_DAYS', 30)),
    backupHour: num('BACKUP_HOUR', 2),
    secret: get('COUNTERSIGN_SECRET'),
    adminPassword: get('ADMIN_PASSWORD'),
    adminCookieSecure: get('ADMIN_COOKIE_SECURE') === '1',
    adminEmail: get('ADMIN_EMAIL'),
    contactEmail: get('CONTACT_EMAIL'),
    mail: {
      host: get('SMTP_HOST'), port: num('SMTP_PORT', 587), user: get('SMTP_USER'), pass: get('SMTP_PASS'),
      from: get('MAIL_FROM'), dailyLimit: num('MAIL_DAILY_LIMIT', 180),
    },
  };
  if (c.secret.length < 32) throw new Error('COUNTERSIGN_SECRET must be set to at least 32 random characters. Make one with: openssl rand -base64 32');
  if (c.adminPassword.length < 12) throw new Error('ADMIN_PASSWORD must be set to at least 12 characters.');
  if (c.backupHour > 23) throw new Error('BACKUP_HOUR must be from 0 to 23.');
  if (c.mail.host && !c.mail.from) throw new Error('MAIL_FROM must be set when SMTP_HOST is.');
  return c;
}

module.exports = { load };
