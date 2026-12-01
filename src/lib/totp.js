'use strict';
// Codes à usage unique (TOTP, RFC 6238) : compatibles avec les applications d'authentification gratuites
// (Google Authenticator, Microsoft Authenticator, FreeOTP…). Codes à 6 chiffres renouvelés toutes les 30 secondes.

const crypto = require('node:crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const b of buf) { value = (value << 8) | b; bits += 8; while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0; const out = [];
  for (const ch of clean) { value = (value << 5) | B32.indexOf(ch); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}

const newSecret = () => base32(crypto.randomBytes(20));

function hotp(secret, counter) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1000000)).padStart(6, '0');
}

/** Vérifie un code (tolérance d'un pas de 30 s avant ou après). Renvoie le pas utilisé, ou null. */
function verify(secret, code, now = Date.now(), lastStep = null) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const step = Math.floor(now / 30000);
  for (const d of [0, -1, 1]) {
    const s = step + d;
    if (lastStep != null && s <= lastStep) continue; // un code déjà utilisé ne sert pas deux fois
    const a = Buffer.from(hotp(secret, s)), b = Buffer.from(c);
    if (crypto.timingSafeEqual(a, b)) return s;
  }
  return null;
}

const uri = (secret, account, issuer = 'ZotRH') => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

/** Codes de secours (à usage unique), à conserver en lieu sûr. */
const recoveryCodes = (n = 8) => Array.from({ length: n }, () => crypto.randomBytes(5).toString('hex').toUpperCase().replace(/(.{5})/, '$1-'));

module.exports = { newSecret, hotp, verify, uri, recoveryCodes, base32, unbase32 };
