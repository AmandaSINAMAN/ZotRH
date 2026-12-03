'use strict';
process.env.ZOTRH_DATA_KEY = '2'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('notes de frais : déclaration avec justificatif, validation par le responsable, remboursement sur la paie, refus', async (t) => {
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-11-10T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; const ct = r.headers.get('content-type') || ''; return { status: r.status, type: ct, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; }; };
  const admin = client(), lea = client(), chef = client(), autre = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const M = (await admin('POST', '/api/employees', { first_name: 'Marc', last_name: 'Chef', start_date: '2024-01-06' })).data;
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', manager_id: M.id, base_salary: '2000' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06' })).data;
  for (const [e, mail, r] of [[L, 'l@d.re', 'employee'], [M, 'm@d.re', 'manager'], [K, 'k@d.re', 'employee']]) await admin('POST', `/api/employees/${e.id}/account`, { email: mail, password: 'motdepasse-x1', role: r });
  await lea('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-x1' });
  await chef('POST', '/api/login', { email: 'm@d.re', password: 'motdepasse-x1' });
  await autre('POST', '/api/login', { email: 'k@d.re', password: 'motdepasse-x1' });

  assert.equal((await lea('POST', '/api/frais', { category: 'repas', date: '2026-12-01', label: 'x', amount: '10' })).status, 400, 'date future');
  const n1 = (await lea('POST', '/api/frais', { category: 'repas', date: '2026-11-05', label: 'Déjeuner client Saint-Pierre', amount: '18,50' })).data;
  const n2 = (await lea('POST', '/api/frais', { category: 'km', date: '2026-11-06', label: 'Visite entreprise Le Port', km: '42' })).data;
  // Validation impossible sans justificatif ; un collègue ne voit pas la note
  assert.equal((await chef('POST', `/api/frais/${n1.id}/decide`, { status: 'approved' })).status, 400);
  assert.equal((await autre('GET', `/api/frais/${n1.id}/justificatif`)).status, 404);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  assert.equal((await lea('POST', `/api/frais/${n1.id}/justificatif`, jpeg, 'image/jpeg')).status, 201);
  const j = await chef('GET', `/api/frais/${n1.id}/justificatif`);
  assert.equal(j.status, 200); assert.equal(j.type, 'image/jpeg');
  // Le responsable voit les notes de son équipe et valide
  assert.equal((await chef('GET', '/api/frais')).data.claims.length, 2);
  assert.equal((await chef('POST', `/api/frais/${n1.id}/decide`, { status: 'approved' })).data.period, '2026-11');
  assert.equal((await admin('POST', `/api/frais/${n2.id}/decide`, { status: 'approved' })).status, 400, 'tarif au km manquant');
  await admin('PUT', '/api/paie/settings', { km_rate: '0,5' });
  await admin('POST', `/api/frais/${n2.id}/decide`, { status: 'approved' });
  let alerts = (await admin('GET', '/api/alerts')).data;
  assert.ok(!alerts.some((a) => /note\(s\) de frais/.test(a.title)));
  // Sur le bulletin : 18,50 € + 42 km × 0,50 € ajoutés au net
  const slip = (await admin('PUT', `/api/paie/2026-11/${L.id}`, { vars: { reset: true } })).data;
  assert.equal(slip.totals.expenses, 39.5);
  // Refus : motif obligatoire, l'élément de paie est retiré
  const n3 = (await lea('POST', '/api/frais', { category: 'autre', date: '2026-11-07', label: 'Cadeau', amount: '30' })).data;
  alerts = (await admin('GET', '/api/alerts')).data;
  assert.ok(alerts.some((a) => /1 note\(s\) de frais/.test(a.title)), JSON.stringify(alerts).slice(0, 400));
  assert.equal((await chef('POST', `/api/frais/${n3.id}/decide`, { status: 'refused' })).status, 400);
  await chef('POST', `/api/frais/${n3.id}/decide`, { status: 'refused', comment: 'Non remboursable' });
  assert.equal((await chef('POST', `/api/frais/${n1.id}/decide`, { status: 'refused', comment: 'Erreur' })).status, 200);
  const again = (await admin('PUT', `/api/paie/2026-11/${L.id}`, { vars: { reset: true } })).data;
  assert.equal(again.totals.expenses, 21);
  const mine = (await lea('GET', '/api/frais')).data.claims;
  assert.equal(mine.find((x) => x.id === n3.id).comment, 'Non remboursable');
});
