'use strict';
// The clock: mail every minute, a backup and tidying once a day, and a summary on Mondays. The date each was
// last done is kept in the database, so a restart neither repeats nor skips one.
const { localDate } = require('./keys');

function createJobs({ core, mailer, backups, clock = () => new Date() }) {
  const once = async (name, stamp, work) => {
    if (core.setting(name) === stamp) return;
    core.setSetting(name, stamp);
    try { await work(); } catch (e) { console.error(`Countersign: ${name} failed: ${e.message}`); }
  };

  function summary() {
    if (!core.config.adminEmail) return;
    const c = core.counts(), last = core.setting('last_backup'), stuck = core.unreadableKeys();
    const list = o => Object.entries(o).map(([k, n]) => `  ${k || 'not given'}: ${n}`).join('\n') || '  none yet';
    core.queue('summary', core.config.adminEmail, `Countersign this week: ${c.week} new`, [
      `New registrations in the last 7 days: ${c.week}\nAll registrations: ${c.total}\nWaiting for email confirmation: ${c.pending}`,
      `By program:\n${list(c.product)}`, `By employer:\n${list(c.employer)}`,
      `Last backup: ${last ? new Date(last).toLocaleString() : 'none yet'}${core.setting('backup_error') ? `\nThe latest backup failed: ${core.setting('backup_error')}` : ''}`,
      `Emails that could not be sent: ${mailer.failed()}`,
      stuck.length ? `Keys can’t be issued for: ${stuck.join(', ')}. Check COUNTERSIGN_SECRET.` : '',
      'This comes every Monday. If it stops, check on Countersign.'].filter(Boolean).join('\n\n'));
  }

  async function tick() {
    const d = clock(), today = localDate(d);
    if (d.getHours() >= core.config.backupHour) await once('daily_done', today, async () => { core.cleanUp(); await backups.run(); });
    if (d.getDay() === 1 && d.getHours() >= 8) await once('summary_done', today, summary);
    await mailer.run();
  }
  let timer = null;
  const safe = () => tick().catch(e => console.error(`Countersign: ${e.message}`));
  return { tick, start() { timer = setInterval(safe, 60e3); safe(); }, stop() { clearInterval(timer); } };
}

module.exports = { createJobs };
