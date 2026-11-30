'use strict';
// Chiffrement des données bancaires au repos (AES-256-GCM) et hachage des mots de passe.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function loadKey() {
  if (process.env.ZOTRH_DATA_KEY) return Buffer.from(process.env.ZOTRH_DATA_KEY, 'hex');
  if (process.env.NODE_ENV === 'production') {
    throw new Error('ZOTRH_DATA_KEY (64 caractères hexadécimaux) est obligatoire en production');
  }
  // Développement : clé locale générée au premier lancement.
  const file = path.join(__dirname, '..', '..', 'data', '.dev-data-key');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  return Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
}

let KEY;
const key = () => (KEY ||= loadKey());

function encrypt(plain) {
  if (plain == null || plain === '') return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), data.toString('base64')].join(':');
}

function decrypt(blob) {
  if (!blob) return '';
  const [v, iv, tag, data] = blob.split(':');
  if (v !== 'v1') throw new Error('Format chiffré inconnu');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

/** Chiffrement d'un fichier (bulletin, document) : IV (12 o) + tag (16 o) + données. */
function encryptBuffer(buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]);
}

function decryptBuffer(blob) {
  const d = crypto.createDecipheriv('aes-256-gcm', key(), blob.subarray(0, 12));
  d.setAuthTag(blob.subarray(12, 28));
  return Buffer.concat([d.update(blob.subarray(28)), d.final()]);
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  return `scrypt:${salt.toString('base64')}:${hash.toString('base64')}`;
}

function verifyPassword(pw, stored) {
  const [alg, salt, hash] = String(stored).split(':');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = crypto.scryptSync(pw, Buffer.from(salt, 'base64'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

const token = () => crypto.randomBytes(32).toString('base64url');

module.exports = { encrypt, decrypt, encryptBuffer, decryptBuffer, sha256, hashPassword, verifyPassword, token };
