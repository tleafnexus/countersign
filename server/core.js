'use strict';
// Everything Countersign does, apart from web pages: products and their signing keys, registrations,
// licenses and the mail they cause. The web pages and the programs' requests all go through here.
const crypto = require('crypto');
const keys = require('./keys');

const HOUR = 3600e3, DAY = 24 * HOUR;
const CONFIRM_FOR = 72 * HOUR;       // how long an emailed link works
const PICKUP_AFTER = 7 * DAY;        // how long a program can collect its key after confirmation
const PENDING_KEEP = 30 * DAY;       // unconfirmed requests are deleted after this
const MAILS_PER_ADDRESS = 3;         // confirmation or lost-key emails to one address in a day
const KINDS = ['registered', 'supporter', 'lifetime'];
const EMPLOYER_TYPES = ['public', 'private', 'nonprofit'];
const VOID_REASONS = { program: 'Wrong program', duplicate: 'Duplicate', test: 'Test', refund: 'Refund', other: 'Other' };
const LIMITS = { entity: 120, contact: 80, email: 254, role: 80, use_case: 1000 };

// A message that is safe to show to whoever caused it. fields names the form fields at fault.
class UserError extends Error {
  constructor(message, { status = 400, fields = {} } = {}) { super(message); this.status = status; this.fields = fields; }
}

const token = () => crypto.randomBytes(32).toString('base64url');
const hash = text => crypto.createHash('sha256').update(String(text)).digest('hex');
// One line of plain text: no control characters and no invisible characters that change reading order.
const line = v => (typeof v === 'string' ? v : '').normalize('NFC')
  .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/\s+/g, ' ').trim();
const paragraph = v => (typeof v === 'string' ? v : '').normalize('NFC').replace(/\r\n?/g, '\n')
  .replace(/[^\P{Cc}\n]/gu, ' ').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').trim();
const isEmail = v => /^[^\s@<>(),;:\\"[\]]+@[^\s@<>(),;:\\"[\]]+\.[^\s@<>(),;:\\"[\].]+$/.test(v);

function createCore({ db, config, clock = () => new Date() }) {
  const now = () => clock().toISOString();
  const later = ms => new Date(clock().getTime() + ms).toISOString();
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const get = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const tx = fn => (db.inTransaction ? fn() : db.transaction(fn).immediate());

  const setting = key => get('SELECT value FROM settings WHERE key = ?', key)?.value ?? null;
  const setSetting = (key, value) => run('INSERT INTO settings VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, String(value));
  // The log names registrations by ID only, so erasing someone doesn't leave their details here.
  const log = (action, detail = '', registrationId = null) =>
    run('INSERT INTO activity (at, action, detail, registration_id) VALUES (?, ?, ?, ?)', now(), action, detail, registrationId);

  // ---- Private keys, encrypted with COUNTERSIGN_SECRET so that a stolen backup can't sign anything ----
  const sealKey = crypto.hkdfSync('sha256', config.secret, 'countersign', 'signing-keys', 32);
  function seal(text, label) {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', Buffer.from(sealKey), iv);
    c.setAAD(Buffer.from(label));
    const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
  }
  function unseal(text, label) {
    const raw = Buffer.from(text, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(sealKey), raw.subarray(0, 12), { authTagLength: 16 });
    d.setAAD(Buffer.from(label)); d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  }
  const labelOf = k => `${k.product}/${k.kid}/${k.public_key}`;

  // ---- Products and signing keys ----
  const products = () => all('SELECT * FROM products ORDER BY name');
  const product = code => get('SELECT * FROM products WHERE code = ?', String(code ?? ''));
  const signingKeys = code => all('SELECT * FROM signing_keys WHERE product = ? ORDER BY id', code);
  // What goes in the program: every key that is or was used, plus the spare.
  const publicKeys = code => Object.fromEntries(signingKeys(code).filter(k => ['active', 'spare', 'retired'].includes(k.state)).map(k => [k.kid, k.public_key]));

  function addKey(code, state) {
    const kid = `k${get('SELECT COUNT(*) n FROM signing_keys WHERE product = ?', code).n + 1}`;
    const pair = keys.newPair();
    const row = { product: code, kid, public_key: pair.public };
    run('INSERT INTO signing_keys (product, kid, public_key, private_key, state, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      code, kid, pair.public, state === 'active' ? seal(pair.private, labelOf(row)) : null, state, now());
    return { kid, private: pair.private };
  }

  // Makes a product with its two signing keys. The spare's private half is returned once and never stored.
  function createProduct(input) {
    const code = line(input.code).toLowerCase(), prefix = line(input.prefix).toUpperCase(), name = line(input.name);
    const fields = {};
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(code)) fields.code = 'Use 2 to 31 lowercase letters, numbers or hyphens, starting with a letter.';
    if (['confirm', 'lost-key', 'api', 'healthz', 'assets', 'privacy'].includes(code)) fields.code = 'That name is used by Countersign itself.';
    if (!/^[A-Z][A-Z0-9]{0,18}1$/.test(prefix)) fields.prefix = `Use capital letters and end with the format number, such as ${(code || 'pact').replace(/[^a-z0-9]/g, '').toUpperCase()}1.`;
    if (!name || name.length > 80) fields.name = 'Enter a name of up to 80 characters.';
    if (!fields.code && product(code)) fields.code = 'That product already exists.';
    if (!fields.prefix && get('SELECT 1 FROM products WHERE prefix = ?', prefix)) fields.prefix = 'Another product uses that prefix.';
    if (Object.keys(fields).length) throw new UserError('Please check the form.', { fields });
    return tx(() => {
      run('INSERT INTO products (code, name, prefix, intro, created_at) VALUES (?, ?, ?, ?, ?)', code, name, prefix, paragraph(input.intro).slice(0, 1000), now());
      addKey(code, 'active');
      const spare = addKey(code, 'spare');
      log('product added', code);
      return { code, spare };
    });
  }
  function editProduct(code, input) {
    const name = line(input.name);
    if (!product(code)) throw new UserError('There is no such product.', { status: 404 });
    if (!name || name.length > 80) throw new UserError('Please check the form.', { fields: { name: 'Enter a name of up to 80 characters.' } });
    run('UPDATE products SET name = ?, intro = ? WHERE code = ?', name, paragraph(input.intro).slice(0, 1000), code);
  }

  function activeKey(code) {
    const k = get("SELECT * FROM signing_keys WHERE product = ? AND state = 'active'", code);
    if (!k) throw new Error(`No active signing key for ${code}.`);
    try { return { kid: k.kid, public: k.public_key, private: unseal(k.private_key, labelOf(k)) }; } catch (e) {
      throw new UserError('Keys can’t be issued right now. Please try again later.', { status: 503 });
    }
  }
  // Products whose active key can't be read with the current COUNTERSIGN_SECRET.
  const unreadableKeys = () => products().filter(p => { try { activeKey(p.code); return false; } catch (e) { return true; } }).map(p => p.code);

  // Puts the spare to work. Its private half comes from wherever it was kept offline.
  function switchToSpare(code, privateHalf, stolen) {
    return tx(() => {
      const spare = get("SELECT * FROM signing_keys WHERE product = ? AND state = 'spare'", code);
      if (!spare) throw new UserError('This product has no spare key.');
      const secret = keys.tidy(privateHalf);
      if (!keys.pairMatches(spare.public_key, secret)) throw new UserError(`That isn’t the private half of ${spare.kid}.`, { fields: { private: 'It doesn’t match the spare key.' } });
      const old = get("SELECT * FROM signing_keys WHERE product = ? AND state = 'active'", code);
      run('UPDATE signing_keys SET state = ?, private_key = NULL WHERE id = ?', stolen ? 'stolen' : 'retired', old.id);
      run("UPDATE signing_keys SET state = 'active', private_key = ? WHERE id = ?", seal(secret, labelOf(spare)), spare.id);
      let reissued = 0;
      if (stolen) {
        for (const l of all('SELECT l.*, r.email FROM licenses l JOIN registrations r ON r.id = l.registration_id WHERE l.current = 1 AND l.kid = ? AND r.product = ? AND r.status = \'confirmed\' AND r.voided_at IS NULL', old.kid, code)) {
          issue(l.registration_id, { kind: l.kind, expires: l.expires, reason: 'signing key replaced' });
          mailKey(l.registration_id, 'replaced'); reissued++;
        }
      }
      const next = addKey(code, 'spare');
      log(stolen ? 'signing key stolen' : 'signing key replaced', `${code}: ${old.kid} to ${spare.kid}, ${reissued} reissued`);
      return { spare: next, reissued, from: old.kid, to: spare.kid };
    });
  }
  // For a spare whose private half was lost before it was needed.
  function replaceSpare(code) {
    return tx(() => {
      if (!product(code)) throw new UserError('There is no such product.', { status: 404 });
      run("UPDATE signing_keys SET state = 'dropped' WHERE product = ? AND state = 'spare'", code);
      const spare = addKey(code, 'spare');
      log('spare key replaced', `${code}: ${spare.kid}`);
      return { spare };
    });
  }

  // ---- Mail (written here, sent by mail.js) ----
  const queue = (type, recipient, subject, body) => run('INSERT INTO mail (type, recipient, subject, body, created_at, next_try) VALUES (?, ?, ?, ?, ?, ?)', type, recipient, subject, body, now(), now());
  const mailsToday = (type, recipient) => get('SELECT COUNT(*) n FROM mail WHERE type = ? AND recipient = ? AND created_at > ?', type, recipient, later(-DAY)).n;

  function mailKey(registrationId, why = 'issued') {
    const r = registration(registrationId), p = product(r.product), l = currentLicense(r.id);
    if (!r.email || !l || r.voided_at) return false;
    const opening = {
      issued: `Thank you for registering ${p.name}. Here is your license key.`,
      resent: `Here is your license key for ${p.name}, as requested.`,
      updated: `Your license key for ${p.name} has been updated. Please use this one from now on.`,
      replaced: `We have replaced the signing key behind your ${p.name} license. Please enter this new license key. Your license itself hasn’t changed.`,
    }[why];
    queue('key', r.email, `Your ${p.name} license key`, [
      `Hello ${r.contact},`, opening, l.key_text,
      `Copy the whole key and paste it into ${p.name}. If your copy of ${p.name} registered itself online, it can collect the key without pasting.`,
      `Registration ID: ${r.code}\nRegistered to: ${r.entity}\nLicense: ${l.kind}${l.expires ? `\nGood through: ${l.expires}` : ''}`,
      `Lost it later? Get it again at ${config.publicUrl}/lost-key`].join('\n\n'));
    return true;
  }
  function mailConfirmation(r, secret) {
    // Nothing the visitor typed goes in this message, so the form can't be used to send words to a stranger.
    const p = product(r.product);
    queue('confirm', r.email, `Confirm your ${p.name} registration`, [
      `Someone asked to register ${p.name} with this email address. To confirm it and get the license key, open this link and press the button:`,
      `${config.publicUrl}/confirm/${secret}`,
      'The link works for 72 hours. If this wasn’t you, ignore this message and nothing will happen.'].join('\n\n'));
  }

  // ---- Registrations ----
  const registration = id => get('SELECT * FROM registrations WHERE id = ?', id);
  const currentLicense = id => get('SELECT * FROM licenses WHERE registration_id = ? AND current = 1', id);
  const licensesOf = id => all('SELECT * FROM licenses WHERE registration_id = ? ORDER BY id DESC', id);

  function cleanForm(input, { emailRequired = true } = {}) {
    const f = {
      entity: line(input.entity), contact: line(input.contact), email: line(input.email).toLowerCase(), role: line(input.role),
      use_case: paragraph(input.use_case), employer_type: line(input.employer_type).toLowerCase(),
    };
    const fields = {};
    if (!f.entity) fields.entity = 'Enter the organization or person this copy is registered to.';
    if (!f.contact) fields.contact = 'Enter a contact name.';
    if (f.email ? !isEmail(f.email) : emailRequired) fields.email = 'Enter an email address, such as name@example.org.';
    if (f.employer_type && !EMPLOYER_TYPES.includes(f.employer_type)) fields.employer_type = 'Choose public, private or nonprofit, or leave it blank.';
    for (const [name, max] of Object.entries(LIMITS)) if (f[name].length > max) fields[name] = `Use up to ${max} characters.`;
    if (Object.keys(fields).length) throw new UserError('Please check the form.', { fields });
    return f;
  }

  function insertRegistration(p, f, extra) {
    const row = { product: p.code, ...f, news: 0, notes: '', created_at: now(), confirm_hash: null, confirm_expires: null, pickup_hash: null, ...extra };
    const names = Object.keys(row);
    return Number(run(`INSERT INTO registrations (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`, ...Object.values(row)).lastInsertRowid);
  }

  // A request from the website or from a program. It holds nothing but a promise of a key until the email is confirmed.
  function requestRegistration(input, { source = 'web' } = {}) {
    const p = product(input.product);
    if (!p) throw new UserError('There is no such product.', { status: 404 });
    const f = cleanForm(input);
    let pickup = null;
    if (source === 'program') {
      if (typeof input.pickup_code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(input.pickup_code)) throw new UserError('Please check the form.', { fields: { pickup_code: 'Send 32 random bytes in base64url.' } });
      pickup = hash(input.pickup_code);
      if (get('SELECT 1 FROM registrations WHERE pickup_hash = ?', pickup)) throw new UserError('Please check the form.', { fields: { pickup_code: 'Use a new pickup code for each registration.' } });
    }
    if (mailsToday('confirm', f.email) >= MAILS_PER_ADDRESS) throw new UserError('That address has been sent several confirmation emails today. Please check its inbox and spam folder, or try again tomorrow.', { status: 429 });
    return tx(() => {
      const secret = token();
      const id = insertRegistration(p, f, {
        status: 'pending', source, news: input.news === '1' || input.news === true ? 1 : 0,
        confirm_hash: hash(secret), confirm_expires: later(CONFIRM_FOR), pickup_hash: pickup,
      });
      mailConfirmation({ ...f, product: p.code }, secret);
      return { id, expires: later(CONFIRM_FOR) };
    });
  }

  const byConfirmToken = secret => get('SELECT * FROM registrations WHERE confirm_hash = ? AND confirm_expires > ? AND voided_at IS NULL', hash(secret), now());

  // Pressing the button twice, or going back to the link, shows the same key again.
  function confirmByToken(secret) {
    return tx(() => {
      const r = byConfirmToken(secret);
      if (!r) return null;
      if (r.status === 'pending') confirm(r.id, 'email');
      return registration(r.id);
    });
  }

  function confirm(id, by) {
    return tx(() => {
      const r = registration(id);
      if (!r || r.status !== 'pending') throw new UserError('Only an unconfirmed registration can be confirmed.');
      const n = Number(setting('last_registration') || 0) + 1;
      setSetting('last_registration', n);
      run("UPDATE registrations SET status = 'confirmed', code = ?, confirmed_at = ?, confirmed_by = ?, pickup_expires = ? WHERE id = ?",
        `R-${String(n).padStart(4, '0')}`, now(), by, r.pickup_hash ? later(PICKUP_AFTER) : null, id);
      issue(id, { kind: 'registered', reason: 'registered' });
      log('registration confirmed', by, id);
      mailKey(id);
      const p = product(r.product), done = registration(id);
      if (config.adminEmail && by === 'email') queue('notice', config.adminEmail, `New ${p.name} registration: ${done.code}`,
        [`Registered to: ${r.entity}`, `Contact: ${r.contact}${r.role ? `, ${r.role}` : ''}`, `Employer: ${r.employer_type || 'not given'}`, `Use: ${r.use_case || 'not given'}`].join('\n'));
      return done;
    });
  }

  // Signs a license for a registration and makes it the current one. The first issue date always stays.
  function issue(id, { kind, expires = null, reason }) {
    return tx(() => {
      const r = registration(id), p = product(r.product), pair = activeKey(r.product);
      const issued = get('SELECT MIN(issued) d FROM licenses WHERE registration_id = ?', id).d || keys.localDate(clock());
      const payload = { v: keys.FORMAT, product: r.product, kid: pair.kid, id: r.code, entity: r.entity, contact: r.contact, kind, issued };
      if (expires) payload.expires = expires;
      const text = keys.signKey(p.prefix, payload, pair);
      if (currentLicense(id)?.key_text === text) return text;
      run('UPDATE licenses SET current = 0 WHERE registration_id = ?', id);
      // Changing something and changing it back signs the very same key again, so bring that one back.
      const same = get('SELECT id FROM licenses WHERE key_text = ?', text);
      if (same) run('UPDATE licenses SET current = 1 WHERE id = ?', same.id);
      else run('INSERT INTO licenses (registration_id, key_text, kid, kind, issued, expires, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, text, pair.kid, kind, issued, expires, reason, now());
      return text;
    });
  }

  // Added by hand on the admin page: no confirmation needed, any kind.
  function addByHand(input) {
    const p = product(input.product);
    if (!p) throw new UserError('Please check the form.', { fields: { product: 'Choose a product.' } });
    const f = cleanForm(input, { emailRequired: false }), kind = checkKind(input.kind);
    return tx(() => {
      const n = Number(setting('last_registration') || 0) + 1;
      setSetting('last_registration', n);
      const id = insertRegistration(p, f, { status: 'confirmed', source: 'admin', notes: paragraph(input.notes).slice(0, 5000), code: `R-${String(n).padStart(4, '0')}`, confirmed_at: now(), confirmed_by: 'admin' });
      issue(id, { kind, reason: 'added by hand' });
      log('registration added', kind, id);
      if (input.send === '1') mailKey(id);
      return id;
    });
  }
  function checkKind(kind) {
    if (!KINDS.includes(kind)) throw new UserError('Please check the form.', { fields: { kind: 'Choose a kind.' } });
    return kind;
  }

  // Corrects the record. A new key is made only if something inside the key changed.
  function edit(id, input) {
    return tx(() => {
      const r = registration(id);
      if (!r || r.status === 'erased') throw new UserError('That registration can’t be changed.');
      if (r.voided_at) throw new UserError('That registration is voided. Undo that first.');
      const f = cleanForm(input, { emailRequired: r.source !== 'admin' }), notes = paragraph(input.notes).slice(0, 5000);
      run('UPDATE registrations SET entity = ?, contact = ?, email = ?, role = ?, use_case = ?, employer_type = ?, notes = ? WHERE id = ?', f.entity, f.contact, f.email, f.role, f.use_case, f.employer_type, notes, id);
      if (r.status !== 'confirmed') return { reissued: false };
      const before = currentLicense(id), kind = checkKind(input.kind || before.kind);
      const reissued = f.entity !== r.entity || f.contact !== r.contact || kind !== before.kind;
      if (reissued) {
        issue(id, { kind, expires: before.expires, reason: kind !== before.kind ? `changed from ${before.kind} to ${kind}` : 'details corrected' });
        if (input.send === '1') mailKey(id, 'updated');
      }
      log('registration changed', kind !== before.kind ? `${before.kind} to ${kind}` : '', id);
      return { reissued };
    });
  }

  // Takes a mistaken or refunded license out of the lists and totals, and stops handing out its key. The record
  // and its ID stay. Programs check keys by themselves, so a copy that already has the key keeps working.
  function voidLicense(id, reason) {
    if (!Object.hasOwn(VOID_REASONS, reason ?? '')) throw new UserError('Please check the form.', { fields: { reason: 'Choose a reason.' } });
    tx(() => {
      const r = registration(id);
      if (!r || r.status === 'pending' || r.voided_at) throw new UserError('That registration can’t be voided.');
      run('UPDATE registrations SET voided_at = ?, void_reason = ? WHERE id = ?', now(), reason, id);
      const text = currentLicense(id)?.key_text;
      if (text) run("DELETE FROM mail WHERE type = 'key' AND sent_at IS NULL AND recipient = ? AND instr(body, ?) > 0", r.email, text);
      log('license voided', VOID_REASONS[reason], id);
    });
  }
  function undoVoid(id) {
    return tx(() => {
      const r = registration(id);
      if (!r?.voided_at) throw new UserError('That registration isn’t voided.');
      run('UPDATE registrations SET voided_at = NULL, void_reason = NULL WHERE id = ?', id);
      log('void undone', '', id);
      // If the signing key was stolen in the meantime, this license missed being reissued.
      const l = currentLicense(id);
      const reissued = r.status === 'confirmed' && get('SELECT state FROM signing_keys WHERE product = ? AND kid = ?', r.product, l.kid).state === 'stolen';
      if (reissued) issue(id, { kind: l.kind, expires: l.expires, reason: 'signing key replaced' });
      return { reissued };
    });
  }

  // Removes the person and keeps the proof of the license: ID, entity, kind and dates. The key text holds
  // the contact name, so it goes too.
  function erase(id) {
    tx(() => {
      const r = registration(id);
      if (!r) throw new UserError('There is no such registration.', { status: 404 });
      if (r.status === 'pending') return void removePending(id);
      if (r.email) run('DELETE FROM mail WHERE recipient = ?', r.email);
      run("DELETE FROM mail WHERE type = 'notice' AND subject LIKE ?", `%: ${r.code}`);
      run('UPDATE licenses SET key_text = NULL WHERE registration_id = ?', id);
      run("UPDATE registrations SET status = 'erased', contact = '', email = '', role = '', use_case = '', notes = '', news = 0, confirm_hash = NULL, pickup_hash = NULL WHERE id = ?", id);
      log('contact details erased', '', id);
    });
  }
  const removePending = id => run("DELETE FROM registrations WHERE id = ? AND status = 'pending'", id);

  // Always quiet about whether the address is known.
  function resendLost(email) {
    const address = line(email).toLowerCase();
    if (!isEmail(address)) throw new UserError('Please check the form.', { fields: { email: 'Enter an email address, such as name@example.org.' } });
    if (mailsToday('lost', address) >= MAILS_PER_ADDRESS) return;
    const rows = all(`SELECT r.code, r.entity, l.key_text, p.name FROM registrations r JOIN licenses l ON l.registration_id = r.id AND l.current = 1
      JOIN products p ON p.code = r.product WHERE r.email = ? AND r.status = 'confirmed' AND r.voided_at IS NULL ORDER BY r.id`, address);
    if (!rows.length) return;
    queue('lost', address, rows.length === 1 ? `Your ${rows[0].name} license key` : 'Your license keys',
      ['Here is what is registered to this email address.', ...rows.map(r => `${r.name}, registered to ${r.entity} (${r.code}):\n\n${r.key_text}`), 'If you didn’t ask for this, you can ignore it. Only this address was sent the keys.'].join('\n\n'));
  }

  // ---- Requests from programs ----
  function pickup(code) {
    const r = typeof code === 'string' && get('SELECT * FROM registrations WHERE pickup_hash = ?', hash(code));
    if (!r || r.voided_at || (r.status === 'pending' ? r.confirm_expires : r.pickup_expires) <= now()) throw new UserError('That registration wasn’t found. It may have expired.', { status: 404 });
    if (r.status === 'pending') return { status: 'pending' };
    return { status: 'ready', key: currentLicense(r.id).key_text };
  }
  function latest(text) {
    const l = get('SELECT * FROM licenses WHERE key_text = ?', keys.tidy(text));
    const current = l && currentLicense(l.registration_id);
    if (!current || registration(l.registration_id).voided_at) throw new UserError('That key wasn’t found.', { status: 404 });
    return current.id === l.id ? { status: 'current' } : { status: 'updated', key: current.key_text };
  }

  // ---- Lists for the admin page ----
  // Voided registrations are left out unless status asks for them.
  function search({ q = '', product: code = '', kind = '', employer = '', status = '', from = '', to = '' } = {}) {
    const where = [], args = [];
    const add = (sql, ...a) => { where.push(sql); args.push(...a); };
    for (const word of line(q).split(' ').filter(Boolean)) {
      const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
      add("(r.code LIKE ? ESCAPE '\\' OR r.entity LIKE ? ESCAPE '\\' OR r.contact LIKE ? ESCAPE '\\' OR r.email LIKE ? ESCAPE '\\' OR r.notes LIKE ? ESCAPE '\\')", like, like, like, like, like);
    }
    if (code) add('r.product = ?', code);
    if (kind) add('l.kind = ?', kind);
    if (employer) add('r.employer_type = ?', employer === 'none' ? '' : employer);
    add(`r.voided_at IS ${status === 'voided' ? 'NOT NULL' : 'NULL'}`);
    if (status && status !== 'voided') add('r.status = ?', status);
    if (/^\d{4}-\d{2}-\d{2}$/.test(from)) add('l.issued >= ?', from);
    if (/^\d{4}-\d{2}-\d{2}$/.test(to)) add('l.issued <= ?', to);
    return all(`SELECT r.*, l.kind, l.issued, l.expires, l.kid FROM registrations r LEFT JOIN licenses l ON l.registration_id = r.id AND l.current = 1
      WHERE ${where.join(' AND ')} ORDER BY r.id DESC`, ...args);
  }
  function counts() {
    const by = column => Object.fromEntries(all(`SELECT ${column} k, COUNT(*) n FROM registrations r JOIN licenses l ON l.registration_id = r.id AND l.current = 1 WHERE r.status <> 'pending' AND r.voided_at IS NULL GROUP BY 1`).map(x => [x.k, x.n]));
    return {
      total: get("SELECT COUNT(*) n FROM registrations WHERE status <> 'pending' AND voided_at IS NULL").n,
      pending: get("SELECT COUNT(*) n FROM registrations WHERE status = 'pending'").n,
      week: get("SELECT COUNT(*) n FROM registrations WHERE confirmed_at > ? AND voided_at IS NULL", later(-7 * DAY)).n,
      employer: by('r.employer_type'), kind: by('l.kind'), product: by('r.product'),
    };
  }
  const activity = (limit = 200) => all('SELECT a.*, r.code FROM activity a LEFT JOIN registrations r ON r.id = a.registration_id ORDER BY a.id DESC LIMIT ?', limit);
  const activityOf = id => all('SELECT * FROM activity WHERE registration_id = ? ORDER BY id DESC', id);

  // Daily tidying: old requests, and sent mail, which holds people's addresses.
  function cleanUp() {
    run("DELETE FROM registrations WHERE status = 'pending' AND created_at < ?", later(-PENDING_KEEP));
    run('DELETE FROM mail WHERE sent_at < ? OR (sent_at IS NULL AND next_try IS NULL AND created_at < ?)', later(-PENDING_KEEP), later(-PENDING_KEEP));
  }

  return {
    db, config, now, later, setting, setSetting, log, products, product, signingKeys, publicKeys, createProduct, editProduct, switchToSpare,
    replaceSpare, unreadableKeys, registration, currentLicense, licensesOf, requestRegistration, byConfirmToken, confirmByToken, confirm,
    addByHand, edit, voidLicense, undoVoid, erase, resendLost, mailKey, pickup, latest, search, counts, activity, activityOf, cleanUp, queue,
  };
}

module.exports = { createCore, UserError, KINDS, EMPLOYER_TYPES, VOID_REASONS, LIMITS };
