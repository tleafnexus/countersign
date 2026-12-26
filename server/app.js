'use strict';
// Puts the parts together. The tests use this with their own settings, clock and mail transport.
const { open } = require('./db');
const { createCore } = require('./core');
const { createMailer } = require('./mail');
const { createBackups } = require('./backup');
const { createJobs } = require('./jobs');
const { createPublic } = require('./public');
const { createAdmin } = require('./admin');

function create(config, { clock, transport } = {}) {
  const db = open(config);
  const core = createCore({ db, config, clock });
  const mailer = createMailer(core, { transport });
  const backups = createBackups(core, clock);
  const jobs = createJobs({ core, mailer, backups, clock });
  return { db, core, mailer, backups, jobs, publicApp: createPublic({ core, mailer }), adminApp: createAdmin({ core, mailer, backups }) };
}

module.exports = { create };
