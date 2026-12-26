'use strict';
// What the public site and the admin page share: headers, the shared files, rate limits and error pages.
const path = require('path');
const express = require('express');
const { html, page } = require('./html');

function base({ trustProxy = 0 } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  app.set('trust proxy', trustProxy);
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
    });
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.use('/assets', express.static(path.join(__dirname, '..', 'public'), { index: false, setHeaders: res => res.set('Cache-Control', 'public, max-age=3600') }));
  return app;
}

// Allows max requests per visitor in each window. Kept in memory, so a restart clears it.
function limiter(max, windowMs, clock = Date.now) {
  const seen = new Map();
  return key => {
    const t = clock();
    if (seen.size > 10000) for (const [k, v] of seen) if (v.until <= t) seen.delete(k);
    let v = seen.get(key);
    if (!v || v.until <= t) seen.set(key, v = { n: 0, until: t + windowMs });
    return ++v.n > max ? Math.ceil((v.until - t) / 1000) : 0;
  };
}

const message = (title, text) => page({ title, body: html`<h1>${title}</h1><p>${text}</p>` });

function finish(app) {
  app.use((req, res) => res.status(404).send(message('Page not found', 'Check the address, or start again from the first page.')));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    const status = err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).send(message(status === 500 ? 'Something went wrong' : 'That didn’t work', status === 500 ? 'Please try again in a few minutes.' : err.fields ? err.message : 'The request couldn’t be read.'));
  });
  return app;
}

module.exports = { base, limiter, message, finish };
