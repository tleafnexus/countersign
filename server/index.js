'use strict';
const { load } = require('./config');
const { create } = require('./app');

let app, config;
try { config = load(); app = create(config); } catch (e) {
  console.error(`Countersign can't start: ${e.message}`);
  process.exit(1);
}
const servers = [
  app.publicApp.listen(config.publicPort, () => console.log(`Countersign: public site on port ${config.publicPort}, for ${config.publicUrl}`)),
  app.adminApp.listen(config.adminPort, () => console.log(`Countersign: admin page on port ${config.adminPort}. Keep this port off the internet.`)),
];
if (!app.mailer.configured) console.log('Countersign: email is not set up (SMTP_HOST), so nothing will be sent.');
for (const code of app.core.unreadableKeys()) console.error(`Countersign: the signing key for ${code} can't be read with this COUNTERSIGN_SECRET, so its keys can't be issued.`);
app.jobs.start();

let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  app.jobs.stop();
  setTimeout(() => process.exit(0), 5000).unref();
  Promise.all(servers.map(s => new Promise(done => { s.close(done); s.closeIdleConnections(); }))).then(() => { app.db.close(); process.exit(0); });
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
