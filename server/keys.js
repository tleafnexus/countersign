'use strict';
// The license key format, exactly as docs/connection-standard.md defines it:
//   <PREFIX>.<payload>.<signature>
// The signature covers the text "<PREFIX>.<payload>" as it appears in the key. Nothing here touches the
// database, so other Node programs can copy checkKey() and tidy() as they are.
const crypto = require('crypto');

const FORMAT = 1;
const MAX_LENGTH = 4096;
const REQUIRED = ['v', 'product', 'kid', 'id', 'entity', 'contact', 'kind', 'issued'];
const B64URL = /^[A-Za-z0-9_-]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const publicKey = x => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
const privateKey = (x, d) => crypto.createPrivateKey({ key: { kty: 'OKP', crv: 'Ed25519', x, d }, format: 'jwk' });

// A new signing pair. Both halves are 32 bytes in base64url.
function newPair() {
  const jwk = crypto.generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
  return { public: jwk.x, private: jwk.d };
}

// Does this private half belong to this public half?
function pairMatches(pub, priv) {
  try {
    const test = crypto.randomBytes(32);
    const x = crypto.createPublicKey(privateKey(pub, priv)).export({ format: 'jwk' }).x;
    return x === pub && crypto.verify(null, test, publicKey(pub), crypto.sign(null, test, privateKey(pub, priv)));
  } catch (e) { return false; }
}

function signKey(prefix, payload, pair) {
  const body = `${prefix}.${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
  const signature = crypto.sign(null, Buffer.from(body, 'ascii'), privateKey(pair.public, pair.private));
  return `${body}.${signature.toString('base64url')}`;
}

const tidy = text => String(text ?? '').replace(/\s+/g, '');

function localDate(d = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Checks a key the way a licensed program does. publicKeys is { k1: '<base64url>', k2: ... }.
// Returns { valid: true, expired, license } or { valid: false, reason }, where reason is one of
// damaged, product or version (an unknown v or kid, which a newer release of the program may know).
function checkKey(text, { prefix, product, publicKeys, today = localDate() }) {
  const no = reason => ({ valid: false, reason });
  const key = tidy(text);
  if (!key || key.length > MAX_LENGTH) return no('damaged');
  const parts = key.split('.');
  if (parts.length !== 3 || !B64URL.test(parts[1]) || !B64URL.test(parts[2])) return no('damaged');
  let license;
  try { license = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch (e) { return no('damaged'); }
  if (!license || typeof license !== 'object' || Array.isArray(license)) return no('damaged');
  if (license.v !== undefined && license.v !== FORMAT) return no('version');
  if (license.product !== undefined && license.product !== product) return no('product');
  if (parts[0] !== prefix) return no('damaged');
  if (license.kid !== undefined && !Object.hasOwn(publicKeys, license.kid)) return no('version');
  if (license.kid === undefined) return no('damaged');
  let good = false;
  try {
    good = crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'),
      publicKey(publicKeys[license.kid]), Buffer.from(parts[2], 'base64url'));
  } catch (e) { /* a signature of the wrong length */ }
  if (!good) return no('damaged');
  if (REQUIRED.some(f => license[f] === undefined || license[f] === '')) return no('damaged');
  if (license.expires !== undefined && !DATE.test(license.expires)) return no('damaged');
  return { valid: true, expired: !!license.expires && today > license.expires, license };
}

module.exports = { FORMAT, newPair, pairMatches, signKey, checkKey, tidy, localDate };
