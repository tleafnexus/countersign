'use strict';
// One file a night, countersign-YYYY-MM-DD_HHMM.sqlite, copied safely while Countersign runs. Files older
// than BACKUP_KEEP_DAYS are deleted. Put one back with tools/restore.js.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const { localDate } = require('./keys');

const NAME = /^countersign-\d{4}-\d{2}-\d{2}_\d{4}\.sqlite$/;

function check(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (db.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('The backup file is damaged.');
    return db.prepare("SELECT COUNT(*) n FROM registrations WHERE status <> 'pending'").get().n;
  } finally { db.close(); }
}

function createBackups(core, clock = () => new Date()) {
  const { backupDir, backupKeepDays } = core.config;
  const list = () => (fs.existsSync(backupDir) ? fs.readdirSync(backupDir) : []).filter(n => NAME.test(n)).sort().reverse()
    .map(name => ({ name, size: fs.statSync(path.join(backupDir, name)).size }));
  let running = null;

  async function make() {
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      const d = clock(), pad = n => String(n).padStart(2, '0');
      const name = `countersign-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.sqlite`;
      const partial = path.join(backupDir, `${name}.partial`);
      await core.db.backup(partial);
      check(partial);
      fs.renameSync(partial, path.join(backupDir, name));
      core.setSetting('last_backup', core.now()); core.setSetting('backup_error', '');
      // Goes by the date in the name, since copying a file changes the date on the disk.
      const oldest = new Date(d); oldest.setDate(d.getDate() - backupKeepDays);
      const before = `countersign-${localDate(oldest)}`;
      for (const f of list()) if (f.name < before) fs.unlinkSync(path.join(backupDir, f.name));
      return name;
    } catch (e) { core.setSetting('backup_error', e.message); throw e; }
  }
  const run = () => (running ??= make().finally(() => { running = null; }));
  return { run, list };
}

module.exports = { createBackups, check };
