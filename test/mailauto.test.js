'use strict';
const test = require('node:test');
const assert = require('node:assert');

test("e-mails : activés d'office avec la clé du serveur, réponses à l'administrateur, désactivables", async (t) => {
  process.env.BREVO_API_KEY = 'xkeysib-' + 'a'.repeat(40); process.env.MAIL_FROM = 'notifications@exemple.re';
  t.after(() => { delete process.env.BREVO_API_KEY; delete process.env.MAIL_FROM; });
  const { openDb } = require('../src/db'); const { createApp } = require('../src/app');
  const sent = [];
  const fetchImpl = async (url, o) => { if (/brevo/.test(url)) { sent.push(JSON.parse(o.body)); return { ok: true, status: 201, json: async () => ({}), text: async () => '' }; } return { ok: false, status: 404, text: async () => '' }; };
  const server = createApp(openDb(':memory:'), { noTimers: true, fetchImpl }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r.json(); };
  await call('POST', '/api/signup', { companyName: 'Structure Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'rh@structure.re', password: 'Zt-essai-2026!' });
  let m = await call('GET', '/api/mail/settings');
  assert.equal(m.active, true); assert.equal(m.enabled, true); assert.equal(m.auto, true); assert.equal(m.own_key, false);
  assert.equal(m.reply_to, 'rh@structure.re'); assert.equal(m.sender_email, 'notifications@exemple.re');
  m = await call('PUT', '/api/mail/settings', { enabled: false });
  assert.equal(m.active, false); assert.equal(m.enabled, false);
});
