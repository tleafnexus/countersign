'use strict';
// Puts a backup back: node tools/restore.js <backup file>. Stop Countersign first (see README.md).
// The database being replaced is kept beside it.
const fs = require('fs');
const path = require('path');
const { check } = require('../server/backup');

const dataDir = path.resolve(process.env.DATA_DIR || './data'), backupDir = path.resolve(process.env.BACKUP_DIR || path.join(dataDir, 'backups'));
const wanted = process.argv[2];
if (!wanted) {
  console.error('Give the backup to restore: node tools/restore.js countersign-YYYY-MM-DD_HHMM.sqlite');
  process.exit(1);
}
const file = fs.existsSync(wanted) ? wanted : path.join(backupDir, wanted);
try {
  const n = check(file), live = path.join(dataDir, 'countersign.sqlite');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(file, `${live}.restoring`);
  const kept = `${live}.replaced-${Date.now()}`;
  // The -wal file holds the latest changes, so it is kept with the database it belongs to.
  for (const end of ['', '-wal', '-shm']) if (fs.existsSync(live + end)) fs.renameSync(live + end, kept + end);
  fs.renameSync(`${live}.restoring`, live);
  console.log(`Restored ${n} registrations from ${path.basename(file)}. Start Countersign again.`);
  if (fs.existsSync(kept)) console.log(`The previous database was kept as ${path.basename(kept)}.`);
} catch (e) {
  console.error(`Nothing was restored: ${e.message}`);
  process.exit(1);
}
