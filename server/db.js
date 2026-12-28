'use strict';
// The database: one SQLite file. MIGRATIONS run in order, once each; never edit one that has been released,
// add another. A database that already holds data is copied to the backup folder before it is changed.
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const MIGRATIONS = [`
CREATE TABLE products (
  code TEXT PRIMARY KEY, name TEXT NOT NULL, prefix TEXT NOT NULL UNIQUE, intro TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
-- state: active (signs new keys), spare (public half only; its private half is kept offline),
-- retired (no longer signs, still accepted), stolen (programs must drop it) or dropped (a spare never used).
CREATE TABLE signing_keys (
  id INTEGER PRIMARY KEY, product TEXT NOT NULL REFERENCES products(code), kid TEXT NOT NULL,
  public_key TEXT NOT NULL, private_key TEXT, state TEXT NOT NULL, created_at TEXT NOT NULL,
  UNIQUE (product, kid)
);
CREATE UNIQUE INDEX one_active_key ON signing_keys(product) WHERE state = 'active';
CREATE TABLE registrations (
  id INTEGER PRIMARY KEY, code TEXT UNIQUE, product TEXT NOT NULL REFERENCES products(code),
  status TEXT NOT NULL, source TEXT NOT NULL,
  entity TEXT NOT NULL, contact TEXT NOT NULL, email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT '', use_case TEXT NOT NULL DEFAULT '', employer_type TEXT NOT NULL DEFAULT '',
  news INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL, confirmed_at TEXT, confirmed_by TEXT,
  confirm_hash TEXT UNIQUE, confirm_expires TEXT, pickup_hash TEXT UNIQUE, pickup_expires TEXT
);
CREATE INDEX registrations_email ON registrations(email);
CREATE TABLE licenses (
  id INTEGER PRIMARY KEY, registration_id INTEGER NOT NULL REFERENCES registrations(id),
  key_text TEXT UNIQUE, kid TEXT NOT NULL, kind TEXT NOT NULL, issued TEXT NOT NULL, expires TEXT,
  current INTEGER NOT NULL DEFAULT 1, reason TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX one_current_license ON licenses(registration_id) WHERE current = 1;
CREATE TABLE mail (
  id INTEGER PRIMARY KEY, recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT, type TEXT NOT NULL,
  created_at TEXT NOT NULL, sent_at TEXT, tries INTEGER NOT NULL DEFAULT 0, next_try TEXT, last_error TEXT
);
CREATE TABLE activity (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
  registration_id INTEGER REFERENCES registrations(id)
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`, `
-- A voided registration keeps its status, so undoing the void puts it back as it was.
ALTER TABLE registrations ADD COLUMN voided_at TEXT;
ALTER TABLE registrations ADD COLUMN void_reason TEXT;
`];

function open(config) {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const db = new Database(path.join(config.dataDir, 'countersign.sqlite'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('secure_delete = ON');
  const version = db.pragma('user_version', { simple: true });
  if (version > MIGRATIONS.length) {
    db.close();
    throw new Error('This database was made by a newer version of Countersign. Update Countersign, or restore an older backup.');
  }
  if (version > 0 && version < MIGRATIONS.length) {
    fs.mkdirSync(config.backupDir, { recursive: true });
    const file = path.join(config.backupDir, `before-update-${version}-${Date.now()}.sqlite`);
    db.prepare('VACUUM INTO ?').run(file);
  }
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.transaction(() => { db.exec(MIGRATIONS[i]); db.pragma(`user_version = ${i + 1}`); })();
  }
  return db;
}

module.exports = { open };
