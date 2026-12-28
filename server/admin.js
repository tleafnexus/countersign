'use strict';
// The admin page. It listens on its own port, which must never be reachable from the internet, and needs
// ADMIN_PASSWORD as well. A sign-in lasts 12 hours; changing the password or the secret ends all of them.
const crypto = require('crypto');
const express = require('express');
const { html, page, field, select, employerField, keyBox, EMPLOYER_NAMES } = require('./html');
const { base, limiter, finish } = require('./web');
const { KINDS, VOID_REASONS, LIMITS, UserError } = require('./core');

const HOUR = 3600e3;
const STATUS = { confirmed: 'Confirmed', pending: 'Not confirmed', erased: 'Details erased' };
const statusOf = r => (r.voided_at ? `Voided: ${VOID_REASONS[r.void_reason]}` : STATUS[r.status]);
const KEY_STATE = {
  active: 'Signs new keys', spare: 'Spare, kept offline', retired: 'No longer signs, still accepted',
  stolen: 'Stolen. Remove it from the program', dropped: 'Never used. Remove it from the program',
};

function createAdmin({ core, mailer, backups }) {
  const { config } = core;
  const app = base();
  const attempts = limiter(10, HOUR / 4);
  const send = () => { mailer.run().catch(e => console.error(`Countersign: mail failed: ${e.message}`)); };

  // ---- Signing in ----
  const cookieKey = crypto.createHash('sha256').update(`${config.secret}\n${config.adminPassword}`).digest();
  const mac = text => crypto.createHmac('sha256', cookieKey).update(text).digest('base64url');
  const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());
  const signedIn = req => {
    const [until, sum] = (/(?:^|;\s*)countersign_admin=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '').split('.');
    return !!sum && same(mac(until), sum) && Number(until) > Date.now();
  };
  const cookie = { httpOnly: true, sameSite: 'strict', secure: config.adminCookieSecure, path: '/' };

  app.use(express.urlencoded({ extended: false, limit: '50kb' }));
  // Refuse a form sent from any other site, even if the browser attached the cookie. Over plain HTTP a browser
  // sends no Sec-Fetch-Site, so the check rests on Origin, which "no-referrer" would turn into "null".
  app.use((req, res, next) => { res.set('Referrer-Policy', 'same-origin'); next(); });
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    const from = req.headers['sec-fetch-site'], origin = req.headers.origin;
    let ok = !from || from === 'same-origin';
    if (ok && origin) try { ok = new URL(origin).host === req.headers.host; } catch (e) { ok = from === 'same-origin'; }
    next(ok ? undefined : new UserError('That form came from another site.', { status: 403 }));
  });

  const loginPage = (error = '') => page({ title: 'Sign in', body: html`<h1>Countersign admin</h1>
<form method="post" action="/sign-in">${field('password', 'Password', { type: 'password', required: true, error, autocomplete: 'current-password' })}<button>Sign in</button></form>` });
  app.get('/sign-in', (req, res) => (signedIn(req) ? res.redirect(303, '/') : res.send(loginPage())));
  app.post('/sign-in', (req, res) => {
    if (attempts(req.ip)) return res.status(429).send(loginPage('Too many tries. Wait 15 minutes and try again.'));
    if (!same(req.body.password ?? '', config.adminPassword)) { core.log('sign-in failed'); return res.status(401).send(loginPage('That password isn’t right.')); }
    const until = String(Date.now() + 12 * HOUR);
    core.log('signed in');
    res.cookie('countersign_admin', `${until}.${mac(until)}`, { ...cookie, maxAge: 12 * HOUR });
    res.redirect(303, '/');
  });
  app.use((req, res, next) => (signedIn(req) ? next() : res.redirect(303, '/sign-in')));
  app.post('/sign-out', (req, res) => { res.clearCookie('countersign_admin', cookie); res.redirect(303, '/sign-in'); });

  const nav = html`<nav><a href="/">Registrations</a><a href="/products">Programs</a><a href="/mail">Email</a><a href="/activity">Activity</a><a href="/system">System</a><form method="post" action="/sign-out"><button class="plain">Sign out</button></form></nav>`;
  function show(title, body) {
    const stuck = core.unreadableKeys();
    return page({ title, nav, wide: true, body: html`${stuck.length ? html`<p class="alert">Keys can’t be issued for ${stuck.join(', ')}, because COUNTERSIGN_SECRET isn’t the one they were saved with. Put the old value back, or switch to the spare key.</p>` : ''}${body}` });
  }
  const when = t => (t ? new Date(t).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const table = (heads, rows, empty) => (rows.length ? html`<div class="scroll"><table><thead><tr>${heads.map(h => html`<th scope="col">${h}</th>`)}</tr></thead><tbody>${rows}</tbody></table></div>` : html`<p class="note">${empty}</p>`);

  // ---- Registrations ----
  const filters = q => Object.fromEntries(['q', 'product', 'kind', 'employer', 'status', 'from', 'to'].map(k => [k, typeof q[k] === 'string' ? q[k] : '']));
  const PAGE = 100;
  app.get('/', (req, res) => {
    const f = filters(req.query), c = core.counts(), rows = core.search(f), hidden = f.status ? 0 : core.search({ ...f, status: 'voided' }).length, products = core.products();
    const n = Math.max(1, Math.min(Math.ceil(rows.length / PAGE) || 1, parseInt(req.query.page, 10) || 1));
    const link = extra => `?${new URLSearchParams(Object.entries({ ...f, ...extra }).filter(([, v]) => v))}`;
    res.send(show('Registrations', html`<h1>Registrations</h1>
<dl class="tallies"><div><dt>All</dt><dd>${c.total}</dd></div><div><dt>Last 7 days</dt><dd>${c.week}</dd></div>${Object.entries(EMPLOYER_NAMES).map(([k, name]) => html`<div><dt>${name}</dt><dd>${c.employer[k] || 0}</dd></div>`)}<div><dt>Employer not given</dt><dd>${c.employer[''] || 0}</dd></div><div><dt>Not confirmed</dt><dd>${c.pending}</dd></div></dl>
<form class="filters" method="get" action="/">
${field('q', 'Search', { value: f.q, type: 'search' })}
${select('product', 'Program', [['', 'All'], ...products.map(p => [p.code, p.name])], { value: f.product })}
${select('kind', 'Kind', [['', 'All'], ...KINDS.map(k => [k, k])], { value: f.kind })}
${select('employer', 'Employer', [['', 'All'], ...Object.entries(EMPLOYER_NAMES), ['none', 'Not given']], { value: f.employer })}
${select('status', 'Status', [['', 'All but voided'], ...Object.entries(STATUS), ['voided', 'Voided']], { value: f.status })}
${field('from', 'Issued from', { value: f.from, type: 'date' })}
${field('to', 'Issued to', { value: f.to, type: 'date' })}
<button>Filter</button></form>
<p class="actions"><a class="button" href="/registrations/new">Add a registration</a><a class="button plain" href="/registrations.csv${link({})}">Export these to CSV</a></p>
${table(['ID', 'Registered to', 'Contact', 'Program', 'Employer', 'Kind', 'Issued', 'Status'], rows.slice((n - 1) * PAGE, n * PAGE).map(r => html`<tr><td class="nowrap"><a href="/registrations/${r.id}">${r.code || 'Open'}</a></td><td>${r.entity}</td><td>${r.contact}<br><span class="quiet">${r.email}</span></td><td>${r.product}</td><td>${EMPLOYER_NAMES[r.employer_type] || ''}</td><td>${r.kind}</td><td class="nowrap">${r.issued}</td><td>${statusOf(r)}</td></tr>`), Object.values(f).some(Boolean) ? 'Nothing matches those filters.' : hidden ? 'No registrations to show.' : 'No one has registered yet.')}
${hidden ? html`<p class="quiet">${hidden} voided ${hidden === 1 ? 'registration isn’t' : 'registrations aren’t'} shown. <a href="${link({ status: 'voided' })}">Show voided</a></p>` : ''}
${rows.length > PAGE ? html`<p class="actions">${n > 1 ? html`<a href="${link({ page: n - 1 })}">Newer</a>` : ''}<span class="quiet">Page ${n} of ${Math.ceil(rows.length / PAGE)}</span>${n * PAGE < rows.length ? html`<a href="${link({ page: n + 1 })}">Older</a>` : ''}</p>` : ''}`));
  });

  app.get('/registrations.csv', (req, res) => {
    // A cell that starts like a formula gets a quote mark, so a spreadsheet shows it instead of running it.
    const cell = v => { const s = String(v ?? ''); return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
    const cols = ['code', 'product', 'status', 'entity', 'contact', 'email', 'role', 'employer_type', 'use_case', 'news', 'kind', 'issued', 'expires', 'confirmed_at', 'source', 'notes', 'voided_at', 'void_reason'];
    core.log('registrations exported');
    res.set('Content-Disposition', 'attachment; filename="countersign-registrations.csv"').type('text/csv; charset=utf-8')
      .send(`\ufeff${[cols, ...core.search(filters(req.query)).map(r => cols.map(c => r[c]))].map(r => r.map(cell).join(',')).join('\r\n')}\r\n`);
  });

  const details = (v, e, emailOptional) => html`${field('entity', 'Registered to', { value: v.entity, error: e.entity, required: true, max: LIMITS.entity })}
${field('contact', 'Contact name', { value: v.contact, error: e.contact, required: true, max: LIMITS.contact })}
${field('email', 'Email address', { value: v.email, error: e.email, type: 'email', required: !emailOptional, optional: emailOptional, max: LIMITS.email })}
${field('role', 'Role', { value: v.role, error: e.role, optional: true, max: LIMITS.role })}
${employerField(v.employer_type, e.employer_type)}
${field('use_case', 'Use', { value: v.use_case, error: e.use_case, optional: true, max: LIMITS.use_case, rows: 3 })}
${field('notes', 'Private notes', { value: v.notes, optional: true, max: 5000, rows: 3, hint: 'Only shown here.' })}`;
  const kindSelect = (v, e) => select('kind', 'Kind', KINDS.map(k => [k, k]), { value: v, error: e });

  const newPage = (v = { kind: 'lifetime' }, e = {}) => show('Add a registration', core.products().length ? html`<h1>Add a registration</h1>
<p>The key is issued right away, with no email confirmation.</p><form method="post" action="/registrations/new" novalidate>
${select('product', 'Program', core.products().map(p => [p.code, p.name]), { value: v.product, error: e.product })}
${kindSelect(v.kind, e.kind)}${details(v, e, true)}
<label class="choice"><input type="checkbox" name="send" value="1"> Email the key to them</label><button>Issue the key</button></form>` : html`<h1>Add a registration</h1><p>First <a href="/products">add a program</a>.</p>`);
  app.get('/registrations/new', (req, res) => res.send(newPage()));
  app.post('/registrations/new', (req, res) => {
    try { const id = core.addByHand(req.body); send(); res.redirect(303, `/registrations/${id}`); } catch (e) {
      if (!(e instanceof UserError) || e.status !== 400) throw e;
      res.status(400).send(newPage(req.body, e.fields));
    }
  });

  const find = req => {
    const r = /^\d+$/.test(req.params.id) && core.registration(Number(req.params.id));
    if (!r) throw new UserError('There is no such registration.', { status: 404 });
    return r;
  };
  function detailPage(r, v = r, e = {}, note = '') {
    const l = core.currentLicense(r.id), title = r.code || 'Unconfirmed registration';
    return show(title, html`<p><a href="/">All registrations</a></p><h1>${title}: ${r.entity}</h1>
${note ? html`<p class="note" role="status">${note}</p>` : ''}
<div class="columns"><section>
<dl class="facts"><dt>Status</dt><dd>${statusOf(r)}</dd>${r.voided_at ? html`<dt>Voided</dt><dd>${when(r.voided_at)}</dd>` : ''}<dt>Program</dt><dd>${r.product}</dd><dt>Requested</dt><dd>${when(r.created_at)}, ${{ web: 'on the website', program: 'from inside the program', admin: 'added here' }[r.source]}</dd>
${r.confirmed_at ? html`<dt>Confirmed</dt><dd>${when(r.confirmed_at)}, ${r.confirmed_by === 'email' ? 'by email' : 'by hand'}</dd>` : ''}
${l ? html`<dt>Kind</dt><dd>${l.kind}</dd><dt>First issued</dt><dd>${l.issued}</dd>${l.expires ? html`<dt>Good through</dt><dd>${l.expires}</dd>` : ''}<dt>Signed with</dt><dd>${l.kid}</dd>` : ''}
<dt>Wants news</dt><dd>${r.news ? 'Yes' : 'No'}</dd></dl>
${r.voided_at ? html`<p class="note">This license is left out of your totals, and its key is no longer sent or updated. A copy that already has the key keeps working.</p>` : ''}
${l?.key_text && !r.voided_at ? keyBox(l.key_text) : ''}
<div class="actions">
${r.voided_at ? html`<form method="post" action="/registrations/${r.id}/undo-void"><button>Undo the void</button></form>` : ''}
${r.status === 'confirmed' && r.email && !r.voided_at ? html`<form method="post" action="/registrations/${r.id}/resend"><button>Email the key again</button></form>` : ''}
${r.status === 'pending' ? html`<form method="post" action="/registrations/${r.id}/confirm" data-ask="Issue a key without email confirmation?"><button>Confirm by hand</button></form>` : ''}
${r.status !== 'erased' ? html`<form method="post" action="/registrations/${r.id}/erase" data-ask="${r.status === 'pending' ? 'Delete this unconfirmed request?' : 'Erase this person’s details? The key can’t be re-sent afterwards, and this can’t be undone.'}"><button class="danger">${r.status === 'pending' ? 'Delete the request' : 'Erase contact details'}</button></form>` : ''}
</div>
${r.status !== 'pending' && !r.voided_at ? html`<h2>Void this license</h2>
<p class="quiet">For a mistake, a duplicate, a test or a refund. It leaves your list and totals, and its key is no longer sent or updated. A copy that already has the key keeps working. You can undo this.</p>
<form method="post" action="/registrations/${r.id}/void" novalidate>${select('reason', 'Reason', [['', 'Choose a reason'], ...Object.entries(VOID_REASONS)], { error: e.reason })}<button class="danger">Void</button></form>` : ''}
<h2>History</h2>${table(['When', 'What', ''], core.activityOf(r.id).map(a => html`<tr><td class="nowrap">${when(a.at)}</td><td>${a.action}</td><td>${a.detail}</td></tr>`), 'Nothing yet.')}
</section><section>${r.status === 'erased' || r.voided_at ? '' : html`<h2>Correct or upgrade</h2>
${r.status === 'confirmed' ? html`<p class="quiet">Changing the kind, the name or the contact makes a new key with the same ID and issue date. Programs that check for updates pick it up by themselves.</p>` : ''}
<form method="post" action="/registrations/${r.id}" novalidate>${r.status === 'confirmed' ? kindSelect(v.kind || l.kind, e.kind) : ''}${details(v, e, r.source === 'admin')}
${r.status === 'confirmed' ? html`<label class="choice"><input type="checkbox" name="send" value="1" checked> If a new key is made, email it to them</label>` : ''}<button>Save</button></form>`}</section></div>`);
  }
  const NOTES = { saved: 'Saved.', reissued: 'Saved, and a new key was made.', resent: 'The key is on its way.', confirmed: 'Confirmed. The key has been issued and emailed.', erased: 'The contact details have been erased.', voided: 'Voided.', restored: 'The void has been undone.', renewed: 'The void has been undone. The signing key was replaced in the meantime, so a new license key was made. It hasn’t been emailed.' };
  app.get('/registrations/:id', (req, res) => { const r = find(req); res.send(detailPage(r, r, {}, Object.hasOwn(NOTES, req.query.done || '') ? NOTES[req.query.done] : '')); });
  app.post('/registrations/:id', (req, res) => {
    const r = find(req);
    try { const { reissued } = core.edit(r.id, req.body); send(); res.redirect(303, `/registrations/${r.id}?done=${reissued ? 'reissued' : 'saved'}`); } catch (e) {
      if (!(e instanceof UserError) || e.status !== 400 || !Object.keys(e.fields).length) throw e;
      res.status(400).send(detailPage(r, req.body, e.fields));
    }
  });
  app.post('/registrations/:id/resend', (req, res) => { const r = find(req); if (r.status !== 'confirmed' || r.voided_at) throw new UserError('That key can’t be sent.'); core.mailKey(r.id, 'resent'); core.log('key re-sent', '', r.id); send(); res.redirect(303, `/registrations/${r.id}?done=resent`); });
  app.post('/registrations/:id/confirm', (req, res) => { const r = find(req); core.confirm(r.id, 'admin'); send(); res.redirect(303, `/registrations/${r.id}?done=confirmed`); });
  app.post('/registrations/:id/void', (req, res) => {
    const r = find(req);
    try { core.voidLicense(r.id, req.body.reason); res.redirect(303, `/registrations/${r.id}?done=voided`); } catch (e) {
      if (!(e instanceof UserError) || !e.fields.reason) throw e;
      res.status(400).send(detailPage(r, r, e.fields));
    }
  });
  app.post('/registrations/:id/undo-void', (req, res) => { const r = find(req); res.redirect(303, `/registrations/${r.id}?done=${core.undoVoid(r.id).reissued ? 'renewed' : 'restored'}`); });
  app.post('/registrations/:id/erase', (req, res) => { const r = find(req); core.erase(r.id); res.redirect(303, r.status === 'pending' ? '/' : `/registrations/${r.id}?done=erased`); });

  // ---- Programs and their signing keys ----
  const productsPage = (v = {}, e = {}) => show('Programs', html`<h1>Programs</h1>
${table(['Program', 'Name in keys', 'Prefix', 'Registration page'], core.products().map(p => html`<tr><td><a href="/products/${p.code}">${p.name}</a></td><td>${p.code}</td><td>${p.prefix}</td><td><a href="${config.publicUrl}/${p.code}">${config.publicUrl}/${p.code}</a></td></tr>`), 'No programs yet. Add the first one below.')}
<h2>Add a program</h2><p>The name in keys and the prefix can’t be changed later.</p><form method="post" action="/products" novalidate>
${field('name', 'Name', { value: v.name, error: e.name, required: true, max: 80 })}
${field('code', 'Name in keys', { value: v.code, error: e.code, required: true, max: 31, hint: 'Lowercase, such as pact. It’s also the address of the registration page.' })}
${field('prefix', 'Prefix', { value: v.prefix, error: e.prefix, required: true, max: 20, hint: 'Capital letters and the format number, such as PACT1.' })}
${field('intro', 'Introduction', { value: v.intro, optional: true, max: 1000, rows: 3, hint: 'Shown at the top of the registration page.' })}
<button>Add the program and make its keys</button></form>`);
  app.get('/products', (req, res) => res.send(productsPage()));

  // The spare's private half is shown on this one page and never stored.
  const sparePage = (code, spare, intro) => show('Save the spare key', html`<h1>Save the spare key now</h1>${intro}
<p class="alert">This is the only time the private half of <strong>${spare.kid}</strong> is shown. Save it in a password manager, not on this server.</p>
${keyBox(spare.private)}<p>If the working key is ever lost or stolen, you’ll paste this in to take over.</p><p><a class="button" href="/products/${code}">I’ve saved it</a></p>`);
  app.post('/products', (req, res) => {
    try { const { code, spare } = core.createProduct(req.body); res.send(sparePage(code, spare, html`<p>${core.product(code).name} is ready for registrations.</p>`)); } catch (e) {
      if (!(e instanceof UserError)) throw e;
      res.status(e.status).send(productsPage(req.body, e.fields));
    }
  });
  const findProduct = req => { const p = core.product(req.params.code); if (!p) throw new UserError('There is no such program.', { status: 404 }); return p; };
  function productPage(p, e = {}, v = p) {
    const list = core.signingKeys(p.code), spare = list.find(k => k.state === 'spare');
    return show(p.name, html`<p><a href="/products">All programs</a></p><h1>${p.name}</h1>
<dl class="facts"><dt>Registration page</dt><dd><a href="${config.publicUrl}/${p.code}">${config.publicUrl}/${p.code}</a></dd><dt>Name in keys</dt><dd>${p.code}</dd><dt>Prefix</dt><dd>${p.prefix}</dd></dl>
<h2>Public keys to build into ${p.name}</h2><p>These are safe to publish. Include all of them in every release.</p>${keyBox(JSON.stringify(core.publicKeys(p.code), null, 1))}
<h2>Signing keys</h2>${table(['Key', 'State', 'Made'], list.map(k => html`<tr><td>${k.kid}</td><td>${KEY_STATE[k.state]}</td><td>${when(k.created_at)}</td></tr>`), '')}
<div class="columns"><section><h2>Switch to the spare</h2><p>Do this if the working key is lost or stolen. A new spare is made for the next release of ${p.name}.</p>
<form method="post" action="/products/${p.code}/switch" data-ask="Switch signing to the spare key?" novalidate>${field('private', `Private half of ${spare?.kid || 'the spare'}`, { error: e.private, required: true, max: 200, autocomplete: 'off' })}
<label class="choice"><input type="checkbox" name="stolen" value="1"> The old key was stolen. Reissue every key it signed and email the new ones</label><button>Switch to the spare</button></form></section>
<section><h2>Replace the spare</h2><p>Do this if you’ve lost the private half of the spare. ${p.name} needs a release with the new public key before the new spare is any use.</p>
<form method="post" action="/products/${p.code}/new-spare" data-ask="Make a new spare key?"><button class="plain">Make a new spare</button></form></section></div>
<h2>Registration page</h2><form method="post" action="/products/${p.code}" novalidate>${field('name', 'Name', { value: v.name, error: e.name, required: true, max: 80 })}${field('intro', 'Introduction', { value: v.intro, optional: true, max: 1000, rows: 3 })}<button>Save</button></form>`);
  }
  app.get('/products/:code', (req, res) => res.send(productPage(findProduct(req))));
  app.post('/products/:code', (req, res) => {
    const p = findProduct(req);
    try { core.editProduct(p.code, req.body); res.redirect(303, `/products/${p.code}`); } catch (e) { if (!(e instanceof UserError)) throw e; res.status(400).send(productPage(p, e.fields, req.body)); }
  });
  app.post('/products/:code/switch', (req, res) => {
    const p = findProduct(req);
    try {
      const done = core.switchToSpare(p.code, req.body.private, req.body.stolen === '1');
      send();
      res.send(sparePage(p.code, done.spare, html`<p>${done.to} now signs new keys instead of ${done.from}.${done.reissued ? ` ${done.reissued} ${done.reissued === 1 ? 'key was' : 'keys were'} reissued.` : ''} Add ${done.spare.kid} to the next release of ${p.name}${req.body.stolen === '1' ? `, and remove ${done.from}` : ''}.</p>`));
    } catch (e) { if (!(e instanceof UserError)) throw e; res.status(400).send(productPage(p, e.fields)); }
  });
  app.post('/products/:code/new-spare', (req, res) => { const p = findProduct(req); res.send(sparePage(p.code, core.replaceSpare(p.code).spare, html`<p>Add its public half to the next release of ${p.name}.</p>`)); });

  // ---- Email, activity and system ----
  app.get('/mail', (req, res) => res.send(show('Email', html`<h1>Email</h1>
${mailer.configured ? html`<p>${mailer.sentToday()} sent in the last 24 hours, of ${config.mail.dailyLimit} allowed. ${mailer.waiting()} waiting.</p>` : html`<p class="alert">Email isn’t set up, so nothing is being sent. Set SMTP_HOST and MAIL_FROM. Until then you can confirm registrations by hand.</p>`}
${table(['Made', 'To', 'Subject', 'Result'], mailer.recent().map(m => html`<tr><td class="nowrap">${when(m.created_at)}</td><td>${m.recipient}</td><td>${m.subject}</td><td>${m.sent_at ? `Sent ${when(m.sent_at)}` : m.next_try ? (m.tries ? `Will try again ${when(m.next_try)}. ${m.last_error}` : 'Waiting') : `Gave up. ${m.last_error}`}</td></tr>`), 'No email yet.')}`)));
  app.get('/activity', (req, res) => res.send(show('Activity', html`<h1>Activity</h1>${table(['When', 'What', 'Detail', 'Registration'], core.activity().map(a => html`<tr><td class="nowrap">${when(a.at)}</td><td>${a.action}</td><td>${a.detail}</td><td>${a.registration_id && a.code ? html`<a href="/registrations/${a.registration_id}">${a.code}</a>` : ''}</td></tr>`), 'Nothing yet.')}`)));
  app.get('/system', (req, res) => res.send(show('System', html`<h1>System</h1>
<dl class="facts"><dt>Version</dt><dd>${require('../package.json').version}</dd><dt>Public address</dt><dd>${config.publicUrl}</dd><dt>Last backup</dt><dd>${when(core.setting('last_backup')) || 'None yet'}</dd></dl>
${core.setting('backup_error') ? html`<p class="alert">The latest backup failed: ${core.setting('backup_error')}</p>` : ''}
<form method="post" action="/system/backup"><button>Back up now</button></form>
<h2>Backups</h2><p>Made every night and kept for ${config.backupKeepDays} days. COUNTERSIGN_SECRET and the spare keys aren’t in them, so keep those in a password manager.</p>
${table(['File', 'Size'], backups.list().map(b => html`<tr><td>${b.name}</td><td>${Math.ceil(b.size / 1024)} KB</td></tr>`), 'No backups yet.')}`)));
  app.post('/system/backup', async (req, res) => { await backups.run().catch(e => console.error(`Countersign: backup failed: ${e.message}`)); res.redirect(303, '/system'); });

  return finish(app);
}

module.exports = { createAdmin };
