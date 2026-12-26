'use strict';
// The public site: registration pages, confirmation, lost keys, and the requests programs make.
const express = require('express');
const { html, page, field, employerField, keyBox } = require('./html');
const { base, limiter, message, finish } = require('./web');
const { UserError, LIMITS } = require('./core');

const HOUR = 3600e3;

function createPublic({ core, mailer }) {
  const { config } = core;
  const app = base(config);
  const forms = limiter(10, HOUR), lost = limiter(10, HOUR), asks = limiter(600, HOUR), confirms = limiter(60, HOUR);
  const slow = (limit, req) => {
    const wait = limit(req.ip);
    if (wait) throw Object.assign(new UserError('Too many tries from your network. Please wait a while and try again.', { status: 429 }), { wait });
  };
  const send = () => { mailer.run().catch(e => console.error(`Countersign: mail failed: ${e.message}`)); };

  app.get('/healthz', (req, res) => { core.products(); res.type('text').send('ok'); });

  // ---- Programs (docs/connection-standard.md) ----
  const api = express.Router();
  api.use(express.json({ limit: '10kb' }));
  api.use((req, res, next) => { if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return next(new UserError('Send a JSON object.')); next(); });
  api.post('/registrations', (req, res) => {
    slow(forms, req);
    const r = core.requestRegistration(req.body, { source: 'program' });
    send();
    res.status(202).json({ status: 'pending', expires: r.expires });
  });
  api.post('/registrations/pickup', (req, res) => { slow(asks, req); res.json(core.pickup(req.body.pickup_code)); });
  api.post('/keys/latest', (req, res) => { slow(asks, req); res.json(core.latest(req.body.key)); });
  api.use((req, res) => res.status(404).json({ error: 'There is no such request.' }));
  api.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const known = err instanceof UserError, status = err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status === 500) console.error(err);
    if (err.wait) res.set('Retry-After', String(err.wait));
    else if (status === 429) res.set('Retry-After', '86400');
    res.status(status).json({ error: known ? err.message : status === 500 ? 'Something went wrong.' : 'The request couldn’t be read.', ...(known && Object.keys(err.fields).length ? { fields: err.fields } : {}) });
  });
  app.use('/api/v1', api);

  app.use(express.urlencoded({ extended: false, limit: '20kb' }));

  app.get('/', (req, res) => {
    const list = core.products();
    res.send(page({ title: 'Register', body: html`<h1>Register your copy</h1>
<p class="lead">Registration is free. You’ll get a license key by email to paste into your program.</p>
${list.length ? html`<ul class="products">${list.map(p => html`<li><a href="/${p.code}">${p.name}</a></li>`)}</ul>` : html`<p>No programs are open for registration yet.</p>`}
<p>Already registered? <a href="/lost-key">Get your key again</a>.</p>` }));
  });

  // ---- Lost keys ----
  const lostPage = (value = '', error = '') => page({ title: 'Get your key again', body: html`<h1>Get your key again</h1>
<p>Enter the email address you registered with, and we’ll send your key to it.</p>
<form method="post" action="/lost-key" novalidate>${field('email', 'Email address', { value, error, type: 'email', required: true, max: LIMITS.email, autocomplete: 'email' })}<button>Email my key</button></form>` });
  app.get('/lost-key', (req, res) => res.send(lostPage()));
  app.post('/lost-key', (req, res) => {
    slow(lost, req);
    try { core.resendLost(req.body.email); } catch (e) {
      if (!e.fields?.email) throw e;
      return res.status(400).send(lostPage(req.body.email, e.fields.email));
    }
    res.send(message('Check your email', 'If that address has a registration, its key is on the way. It can take a few minutes, and may land in the spam folder.'));
    send();
  });

  app.get('/privacy', (req, res) => res.send(page({ title: 'Privacy', body: html`<h1>What happens to your details</h1>
<p>Your registration tells us who uses our programs. We don’t sell or share it, and there is no tracking on this site.</p>
<ul>
<li><strong>In your license key:</strong> the name it’s registered to, the contact name, a registration ID, the kind of license and the issue date. Your program shows these to its administrators.</li>
<li><strong>Kept only in our records:</strong> your email address, role, type of employer and how you use the program.</li>
<li><strong>Email:</strong> we send your key and anything you ask for. News about the program is only sent if you tick that box.</li>
<li><strong>Unconfirmed requests</strong> are deleted after 30 days.</li>
</ul>
<h2>Changing or removing your details</h2>
<p>${config.contactEmail ? html`Write to <a href="mailto:${config.contactEmail}">${config.contactEmail}</a>` : 'Reply to the email that brought your key'}. If you ask us to remove your details, we keep only the registration ID, the name it’s registered to, the type of employer, the kind of license and its dates, as proof that you hold it. Copies in our backups are gone within ${config.backupKeepDays} days.</p>` })));

  // ---- Confirmation. Opening the link changes nothing, because mail filters open links by themselves. ----
  const gone = res => res.status(404).send(page({ title: 'Link expired', body: html`<h1>This link no longer works</h1><p>Confirmation links last 72 hours. <a href="/">Register again</a> to get a new one, or <a href="/lost-key">get your key again</a> if you already confirmed.</p>` }));
  app.get('/confirm/:token', (req, res) => {
    slow(confirms, req);
    const r = core.byConfirmToken(req.params.token);
    if (!r) return gone(res);
    const p = core.product(r.product);
    res.send(page({ title: 'Confirm your registration', body: html`<h1>Confirm your registration</h1>
<dl class="facts"><dt>Program</dt><dd>${p.name}</dd><dt>Registered to</dt><dd>${r.entity}</dd><dt>Contact</dt><dd>${r.contact}</dd></dl>
<form method="post"><button>Confirm and get my key</button></form><p class="quiet">If this wasn’t you, close this page. Nothing will be registered.</p>` }));
  });
  app.post('/confirm/:token', (req, res) => {
    slow(confirms, req);
    const r = core.confirmByToken(req.params.token);
    if (!r) return gone(res);
    const p = core.product(r.product), l = core.currentLicense(r.id);
    send();
    res.send(page({ title: 'Your license key', body: html`<p class="stamp">Registered</p><h1>Your ${p.name} license key</h1>
${keyBox(l.key_text)}
${r.source === 'program' ? html`<p>${p.name} will collect this key by itself within a few minutes. If it doesn’t, copy the whole key and paste it in.</p>` : html`<p>Copy the whole key and paste it into ${p.name}.</p>`}
<p>We’ve also emailed it to ${r.email}.</p>
<dl class="facts"><dt>Registration ID</dt><dd>${r.code}</dd><dt>Registered to</dt><dd>${r.entity}</dd><dt>License</dt><dd>${l.kind}</dd></dl>` }));
  });

  // ---- Registration ----
  const form = (p, v = {}, errors = {}) => page({ title: `Register ${p.name}`, body: html`<h1>Register ${p.name}</h1>
${p.intro ? html`<p class="lead">${p.intro}</p>` : ''}
${Object.keys(errors).length ? html`<p class="alert" role="alert">Some answers need fixing. They’re marked below.</p>` : ''}
<form method="post" action="/${p.code}" novalidate>
${field('entity', 'Registered to', { value: v.entity, error: errors.entity, hint: 'Your organization, or your own name. This appears in your key.', required: true, max: LIMITS.entity, autocomplete: 'organization' })}
${field('contact', 'Contact name', { value: v.contact, error: errors.contact, hint: 'This appears in your key too.', required: true, max: LIMITS.contact, autocomplete: 'name' })}
${field('email', 'Email address', { value: v.email, error: errors.email, hint: 'We’ll send a link to confirm it. It isn’t put in your key.', type: 'email', required: true, max: LIMITS.email, autocomplete: 'email' })}
${field('role', 'Your role', { value: v.role, error: errors.role, optional: true, max: LIMITS.role, autocomplete: 'organization-title' })}
${employerField(v.employer_type, errors.employer_type)}
${field('use_case', `How do you use ${p.name}?`, { value: v.use_case, error: errors.use_case, optional: true, max: LIMITS.use_case, rows: 4 })}
<div class="trap" aria-hidden="true"><label for="f-website">Leave this empty</label><input id="f-website" name="website" tabindex="-1" autocomplete="off"></div>
<label class="choice"><input type="checkbox" name="news" value="1"${v.news === '1' ? html` checked` : ''}> Email me occasional news about ${p.name}</label>
<button>Send my confirmation link</button>
<p class="quiet"><a href="/privacy">What happens to your details</a></p></form>` });
  app.get('/:product', (req, res, next) => { const p = core.product(req.params.product); return p ? res.send(form(p)) : next(); });
  app.post('/:product', (req, res, next) => {
    const p = core.product(req.params.product);
    if (!p) return next();
    slow(forms, req);
    const done = () => res.send(page({ title: 'Check your email', body: html`<h1>Check your email</h1><p>We’ve sent a link to the address you gave. Open it and press the button to get your key.</p><p class="quiet">The link works for 72 hours. If it hasn’t come in a few minutes, look in the spam folder.</p>` }));
    if (req.body.website) return done(); // only a bot fills in the hidden field
    try { core.requestRegistration({ ...req.body, product: p.code }); } catch (e) {
      if (e.status !== 400 || !e.fields) throw e;
      return res.status(400).send(form(p, req.body, e.fields));
    }
    done(); send();
  });
  return finish(app);
}

module.exports = { createPublic };
