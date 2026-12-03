'use strict';
process.env.ZOTRH_DATA_KEY = 'f9'.repeat(32);
process.env.ZOTRH_COMMERCE = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/lib/tarifs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { extractPages } = require('../src/lib/payslips');

test('grille tarifaire : réduits, remises, minimum, engagement, lancement', () => {
  let m = T.monthly('complet', { standard: 27, reduced: 3 });
  assert.equal(m.ht, 399); assert.equal(m.tva, 33.92);
  assert.equal(T.monthly('complet', { standard: 2 }).ht, 99, 'minimum');
  m = T.monthly('complet', { standard: 60 }); assert.equal(m.ht, 756, '−10 % à 50 salariés');
  assert.equal(T.monthly('complet', { standard: 100 }).ht, 1120, '−20 % à 100');
  assert.equal(T.monthly('essentiel', { standard: 20 }, { engagement: 'mensuel' }).ht, 120);
  assert.equal(T.monthly('complet', { standard: 30 }, { launch: true }).ht, 294);
  assert.deepEqual([T.setupFee(8), T.setupFee(30), T.setupFee(80)], [0, 290, 590]);
});

test('espace fournisseur : accès, abonnement, facture, vue client', async (t) => {
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00'), noTimers: true, openSignup: true }).listen(0);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(url + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; const ct = r.headers.get('content-type') || ''; return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; }; };
  const op = client(), cl = client();
  await op('POST', '/api/signup', { companyName: 'ZotRH Édition', siret: '11111111100011', firstName: 'Amanda', lastName: 'S', email: 'op@z.re', password: 'Zt-essai-2026!' });
  await cl('POST', '/api/signup', { companyName: 'Client Formation', siret: '22222222200022', firstName: 'C', lastName: 'L', email: 'c@l.re', password: 'Zt-essai-2026!' });
  for (let i = 0; i < 12; i++) await cl('POST', '/api/employees', { first_name: `S${i}`, last_name: 'T', start_date: '2025-01-06' });
  await cl('POST', '/api/employees', { first_name: 'Apprenti', last_name: 'X', start_date: '2026-09-01', end_date: '2028-08-31', contract_type: 'APPRENTISSAGE' });
  await cl('POST', '/api/employees', { first_name: 'Parti', last_name: 'Y', start_date: '2024-01-01', end_date: '2026-10-31', contract_type: 'CDD' });
  assert.equal((await op('GET', '/api/me')).data.operator, true);
  assert.equal((await cl('GET', '/api/me')).data.operator, false);
  assert.equal((await cl('GET', '/api/fournisseur')).status, 403, 'réservé à l\'éditrice');
  assert.equal((await (await fetch(`${url}/api/public/tarifs`)).json()).plans.complet.price, 14);
  let d = (await op('GET', '/api/fournisseur')).data;
  const row = d.rows.find((r) => r.name === 'Client Formation');
  assert.deepEqual(row.counts, { standard: 13, reduced: 1 }, 'gérante + 12 salariés ; parti en octobre non compté ; apprenti à tarif réduit');
  await op('PUT', `/api/fournisseur/abonnements/${row.id}`, { plan: 'complet', status: 'actif', engagement: 'annuel', billing_email: 'compta@l.re' });
  assert.equal((await op('POST', '/api/fournisseur/factures', { company_id: row.id })).status, 400, 'infos vendeur obligatoires');
  await op('PUT', '/api/fournisseur/vendeur', { name: 'ZotRH (Amanda S.)', siret: '11111111100011', address: '1 rue Fictive, 97400 Saint-Denis', iban: 'FR76 0000' });
  const f = (await op('POST', '/api/fournisseur/factures', { company_id: row.id })).data;
  assert.ok(f.id);
  assert.equal((await op('POST', '/api/fournisseur/factures', { company_id: row.id })).status, 400, 'une facture par mois');
  const inv = (await op('GET', '/api/fournisseur/factures')).data[0];
  assert.equal(inv.number, 'F-2026-0001'); assert.equal(inv.ht_cents, 13 * 1400 + 700); assert.equal(inv.tva_cents, Math.round((13 * 14 + 7) * 8.5));
  const pdf = (await op('GET', `/api/fournisseur/factures/${f.id}.pdf`)).data;
  const text = (await extractPages(pdf)).map((p) => p.text).join(' ');
  assert.match(text, /F-2026-0001/); assert.match(text, /Client Formation/); assert.match(text, /8,5/);
  await op('PUT', `/api/fournisseur/factures/${f.id}`, { status: 'payee' });
  // Côté client : abonnement et facture
  const a = (await cl('GET', '/api/abonnement')).data;
  assert.equal(a.plan_label, 'Complet'); assert.equal(a.invoices.length, 1); assert.equal(a.invoices[0].status, 'payee');
  assert.equal((await cl('GET', `/api/abonnement/factures/${f.id}.pdf`)).status, 200);
  assert.equal((await op('GET', `/api/abonnement/factures/${f.id}.pdf`)).status, 404, 'facture d\'une autre structure');
  d = (await op('GET', '/api/fournisseur')).data;
  assert.equal(d.mrr, 189);
});
