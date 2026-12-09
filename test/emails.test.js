'use strict';
process.env.ZOTRH_DATA_KEY = 'b8'.repeat(32);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const until = async (fn, ms = 3000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 30)); } };

test('e-mails automatiques par Brevo : réglages, test, notifications, invitation, récapitulatif', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-mail-'));
  process.env.ZOTRH_VAULT = vault;
  const sent = []; let fail = false;
  const fetchImpl = async (url, o = {}) => {
    if (url.includes('brevo')) {
      if (fail) return { ok: false, status: 401, json: async () => ({ message: 'Key not found' }) };
      sent.push({ key: o.headers['api-key'], body: JSON.parse(o.body) }); return { ok: true, status: 201, json: async () => ({ messageId: 'x' }) };
    }
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  };
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00'), fetchImpl, noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const url = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(url + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'rh@demo.re', password: 'Zt-essai-2026!' });

  // Réglages : clé chiffrée, jamais renvoyée
  assert.equal((await admin('PUT', '/api/mail/settings', { api_key: 'trop courte' })).status, 400);
  const KEY = 'xkeysib-0123456789abcdef0123456789abcdef-AbCdEf';
  let m = (await admin('PUT', '/api/mail/settings', { api_key: KEY, sender_email: 'rh@demo.re', sender_name: 'RH Démo', enabled: true })).data;
  assert.equal(m.has_key, true); assert.equal(m.enabled, true);
  assert.ok(!JSON.stringify(m).includes(KEY), 'la clé ne ressort jamais');
  // Test d'envoi
  assert.equal((await admin('POST', '/api/mail/test')).status, 200);
  assert.equal(sent.length, 1); assert.equal(sent[0].key, KEY);
  await admin('PUT', '/api/mail/settings', { reply_to: 'direction@demo.re' }); assert.equal(sent[0].body.to[0].email, 'rh@demo.re'); assert.equal(sent[0].body.sender.email, 'rh@demo.re');
  fail = true; assert.match((await admin('POST', '/api/mail/test')).data.error, /Key not found/); fail = false;

  // Invitation envoyée par e-mail
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2024-01-08' })).data;
  const inv = (await admin('POST', `/api/employees/${L.id}/invite`, { email: 'lea@exemple.re' })).data;
  assert.equal(inv.emailed, true);
  assert.equal(sent.at(-1).body.replyTo.email, 'direction@demo.re', 'les réponses arrivent à l\'adresse pro');
  const im = sent.at(-1).body;
  assert.equal(im.to[0].email, 'lea@exemple.re'); assert.ok(im.htmlContent.includes(inv.url.replace(/&/g, '&amp;')));
  await lea('POST', `/api/invitations/${inv.url.split('invitation=')[1]}`, { password: 'motdepasse-lea1' });

  // Notification doublée d'un e-mail : réponse à une demande de congé
  const lv = (await lea('POST', '/api/leaves', { type: 'SANS_SOLDE', start_date: '2026-12-21', end_date: '2026-12-22' })).data;
  const n0 = sent.length;
  await admin('POST', `/api/leaves/${lv.id}/decide`, { status: 'approved' });
  const leaveMail = await until(() => sent.slice(n0).find((x) => x.body.to[0].email === 'lea@exemple.re'));
  assert.ok(leaveMail, 'e-mail de réponse au congé');
  assert.match(leaveMail.body.subject, /Congé accepté/);
  // Catégorie désactivée : plus d'e-mail
  await admin('PUT', '/api/mail/settings', { categories: { documents: true, conges: false, arrets: true, frais: true, annonces: false, messages: false, recap: true } });
  const lv2 = (await lea('POST', '/api/leaves', { type: 'SANS_SOLDE', start_date: '2026-12-28', end_date: '2026-12-28' })).data;
  const n1 = sent.length;
  await admin('POST', `/api/leaves/${lv2.id}/decide`, { status: 'refused' });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(sent.slice(n1).filter((x) => x.body.to[0].email === 'lea@exemple.re').length, 0);

  // Choix du salarié : adresse perso, et pas d'e-mail de congés ; puis « plus d'e-mails »
  await admin('PUT', '/api/mail/settings', { categories: { documents: true, conges: true, arrets: true, frais: true, annonces: false, messages: false, recap: true } });
  assert.equal((await lea('PUT', '/api/me/perso', { email: 'lea.perso@laposte.net' })).status, 200);
  await lea('PUT', '/api/me/mail-prefs', { to: 'perso', off: [] });
  const mp = (await lea('GET', '/api/me/mail-prefs')).data;
  assert.equal(mp.current, 'lea.perso@laposte.net'); assert.ok(!mp.categories.some((c) => c.key === 'recap'), 'récapitulatif réservé aux administrateurs');
  const lv3 = (await lea('POST', '/api/leaves', { type: 'SANS_SOLDE', start_date: '2027-01-11', end_date: '2027-01-11' })).data;
  const n2 = sent.length;
  await admin('POST', `/api/leaves/${lv3.id}/decide`, { status: 'approved' });
  assert.ok(await until(() => sent.slice(n2).find((x) => x.body.to[0].email === 'lea.perso@laposte.net')), 'e-mail à l\'adresse perso');
  await lea('PUT', '/api/me/mail-prefs', { to: 'perso', off: ['conges'] });
  const lv4 = (await lea('POST', '/api/leaves', { type: 'SANS_SOLDE', start_date: '2027-01-12', end_date: '2027-01-12' })).data;
  const n3 = sent.length;
  await admin('POST', `/api/leaves/${lv4.id}/decide`, { status: 'approved' });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(sent.slice(n3).filter((x) => /lea/.test(x.body.to[0].email)).length, 0, 'catégorie coupée par le salarié');

  // Récapitulatif du matin : points à traiter
  await lea('POST', '/api/leaves', { type: 'SANS_SOLDE', start_date: '2027-01-04', end_date: '2027-01-04' });
  const rc = (await admin('POST', '/api/mail/recap')).data;
  assert.equal(rc.sent, 1); assert.ok(rc.lines.some((l) => /congé à valider/.test(l)));
  assert.match(sent.at(-1).body.subject, /point\(s\) à traiter/);
  // Journal
  m = (await admin('GET', '/api/mail/settings')).data;
  assert.ok(m.log.some((x) => x.status === 'echec' && /Key not found/.test(x.error)));
  assert.ok(m.log.filter((x) => x.status === 'envoye').length >= 4);
  // Désactivés : rien ne part
  await admin('PUT', '/api/mail/settings', { enabled: false });
  const inv2 = (await admin('POST', `/api/employees/${(await admin('POST', '/api/employees', { first_name: 'K', last_name: 'P', start_date: '2024-01-08' })).data.id}/invite`, { email: 'k@exemple.re' })).data;
  assert.equal(inv2.emailed, false);
});
