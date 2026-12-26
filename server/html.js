'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// html`...` builds a page and escapes every value put into it. Only the result of another html`...` goes in as it is.
class Html { constructor(text) { this.text = text; } toString() { return this.text; } }
const escape = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const put = v => (v === null || v === undefined || v === false ? '' : v instanceof Html ? v.text : Array.isArray(v) ? v.map(put).join('') : escape(v));
const html = (parts, ...values) => new Html(parts.reduce((out, part, i) => out + put(values[i - 1]) + part));

// The address changes whenever the file does, so an update never leaves an old copy in the browser.
const asset = Object.fromEntries(['style.css', 'page.js'].map(name => [name,
  `/assets/${name}?v=${crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, '..', 'public', name))).digest('hex').slice(0, 10)}`]));

const EMPLOYER_NAMES = { public: 'Public', private: 'Private', nonprofit: 'Non-profit' };

function page({ title, body, nav = '', wide = false }) {
  return html`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Countersign</title>
<link rel="stylesheet" href="${asset['style.css']}">
<link rel="icon" href="/assets/icon.svg" type="image/svg+xml">
<script src="${asset['page.js']}" defer></script>
</head>
<body>
<header class="top"><div class="${wide ? 'wide' : 'narrow'}"><a class="brand" href="/"><img src="/assets/icon.svg" alt="" width="28" height="28">Countersign</a>${nav}</div></header>
<main class="${wide ? 'wide' : 'narrow'}">
${body}
</main>
</body>
</html>`.text;
}

// One labeled form field. o: { value, error, hint, type, required, max, rows, optional }
function field(name, label, o = {}) {
  const id = `f-${name}`, notes = [o.hint && `${id}-hint`, o.error && `${id}-error`].filter(Boolean).join(' ');
  const attrs = html`id="${id}" name="${name}"${o.required ? html` required` : ''}${o.max ? html` maxlength="${o.max}"` : ''}${notes ? html` aria-describedby="${notes}"` : ''}${o.error ? html` aria-invalid="true"` : ''}${o.autocomplete ? html` autocomplete="${o.autocomplete}"` : ''}`;
  return html`<div class="field"><label for="${id}">${label}${o.optional ? html` <span class="quiet">(optional)</span>` : ''}</label>
${o.hint ? html`<p class="hint" id="${id}-hint">${o.hint}</p>` : ''}${o.rows ? html`<textarea ${attrs} rows="${o.rows}">${o.value}</textarea>` : html`<input ${attrs} type="${o.type || 'text'}" value="${o.value}">`}
${o.error ? html`<p class="error" id="${id}-error">${o.error}</p>` : ''}</div>`;
}
function select(name, label, options, o = {}) {
  return html`<div class="field"><label for="f-${name}">${label}</label><select id="f-${name}" name="${name}">${options.map(([v, text]) => html`<option value="${v}"${v === (o.value ?? '') ? html` selected` : ''}>${text}</option>`)}</select>${o.error ? html`<p class="error">${o.error}</p>` : ''}</div>`;
}
const employerField = (value, error) => html`<fieldset class="field"><legend>Type of employer <span class="quiet">(optional)</span></legend>
<div class="choices">${Object.entries(EMPLOYER_NAMES).map(([v, text]) => html`<label class="choice"><input type="radio" name="employer_type" value="${v}"${v === value ? html` checked` : ''}> ${text}</label>`)}<label class="choice"><input type="radio" name="employer_type" value=""${value ? '' : html` checked`}> Rather not say</label></div>
${error ? html`<p class="error">${error}</p>` : ''}</fieldset>`;
const keyBox = text => html`<div class="key"><code id="key">${text}</code><button type="button" class="copy" data-copy="key" hidden>Copy key</button></div>`;

module.exports = { html, page, field, select, employerField, keyBox, EMPLOYER_NAMES };
