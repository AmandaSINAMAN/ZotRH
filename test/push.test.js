'use strict';
process.env.ZOTRH_DATA_KEY = '0'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('application installable et notifications : service worker versionné, abonnement, envoi aux bonnes personnes', async (t) => {
  const sent = [];
  let fail410 = false;
  const pushSender = async (sub, payload) => {
    if (fail410) { const e = new Error('gone'); e.statusCode = 410; throw e; }
    sent.push({ endpoint: sub.endpoint, ...JSON.parse(payload) });
  };
  const server = createApp(openDb(':memory:'), { pushSender }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; const ct = r.headers.get('content-type') || ''; return { status: r.status, headers: r.headers, data: ct.includes('json') ? await r.json() : await r.text() }; }; };

  // Service worker : version liée au contenu, jamais mis en cache par le navigateur
  const sw = await client()('GET', '/sw.js');
  assert.equal(sw.status, 200); assert.match(sw.headers.get('cache-control'), /no-cache/);
  const v = (await client()('GET', '/api/version')).data.version;
  assert.ok(sw.data.includes(`const VERSION = '${v}'`));
  const mf = (await client()('GET', '/manifest.webmanifest')).data;
  assert.equal((typeof mf === 'string' ? JSON.parse(mf) : mf).display, 'standalone');

  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', leave_balance_days: 20 })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await lea('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });

  const key = (await admin('GET', '/api/push/key')).data.publicKey;
  assert.ok(key.length > 40);
  assert.equal((await admin('GET', '/api/push/key')).data.publicKey, key, 'clés conservées');
  assert.equal((await admin('POST', '/api/push/subscribe', { subscription: { endpoint: 'http://x' } })).status, 400);
  const keys = { p256dh: 'BKey', auth: 'Auth' };
  const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); };
  await admin('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://push.exemple/admin', keys } });
  await lea('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://push.exemple/lea', keys } });

  // Demande de congé : le service RH est prévenu, pas la salariée
  const d = (await lea('POST', '/api/leaves', { type: 'CP', start_date: '2027-03-01', end_date: '2027-03-05' })).data;
  await until(() => sent.length >= 1); await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sent.map((x) => x.endpoint), ['https://push.exemple/admin']);
  assert.equal(sent[0].title, 'Demande de congé');
  // Décision : la salariée est prévenue
  sent.length = 0;
  await admin('POST', `/api/leaves/${d.id}/decide`, { status: 'approved' });
  await until(() => sent.length >= 1); await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sent.map((x) => [x.endpoint, x.title]), [['https://push.exemple/lea', 'Congé accepté']]);
  // Essai, puis abonnement expiré : il est oublié
  assert.equal((await lea('POST', '/api/push/test')).data.sent, 1);
  fail410 = true;
  assert.equal((await lea('POST', '/api/push/test')).data.sent, 0);
  assert.equal((await lea('GET', '/api/push/status')).data.devices, 0);
});

test('notifications : l\'essai donne la raison d\'un refus, appareil par appareil', async (t) => {
  const { openDb } = require('../src/db');
  const { createApp } = require('../src/app');
  const server = createApp(openDb(':memory:'), { noTimers: true, pushSender: async () => { const e = new Error('refus'); e.statusCode = 403; e.body = '{"reason":"BadJwtToken"}'; throw e; } }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const endpoint = 'https://web.push.apple.com/abc';
  await call('POST', '/api/push/subscribe', { subscription: { endpoint, keys: { p256dh: 'x', auth: 'y' } }, device: 'iPhone/iPad (application)' });
  const st = (await call('GET', `/api/push/status?endpoint=${encodeURIComponent(endpoint)}`)).data;
  assert.equal(st.this_device, true);
  const r = (await call('POST', '/api/push/test', { endpoint })).data;
  assert.equal(r.sent, 0);
  assert.equal(r.results[0].ok, false);
  assert.equal(r.results[0].this_device, true);
  assert.match(r.results[0].message, /BadJwtToken/);
  assert.equal(r.results[0].service, 'web.push.apple.com');
});
