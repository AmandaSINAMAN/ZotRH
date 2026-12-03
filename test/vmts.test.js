'use strict';
process.env.ZOTRH_DATA_KEY = 'c'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { computePayslip } = require('../src/lib/payroll');
const Communes = require('../src/lib/communes');
const TS = require('../src/lib/taxesalaires');
const C = require('../src/lib/compta');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const emp = (extra = {}) => ({ base_salary_cents: 250000, weekly_hours: 35, contract_type: 'CDI', start_date: '2020-01-01', pas_rate: 0, ...extra });

test('versement mobilité : dû à partir de 11 salariés, ligne propre sur le bulletin', async () => {
  assert.equal(Communes.COMMUNES.length, 24);
  assert.equal(Communes.fromAddress('12 rue Juliette Dodu, 97400 Saint-Denis').insee, '97411');
  assert.equal(Communes.fromAddress('Zone artisanale, Sainte-Marie').aom, 'CINOR');
  assert.equal(Communes.fromAddress('3 rue des Écoles, Le Tampon').aom, 'CASUD');
  const small = await computePayslip({ period: '2026-11', company: { headcount: 5, at_rate: 1.2 }, employee: emp({ vm_rate: 2 }), vars: {} });
  assert.ok(!small.lines.some((l) => /Versement mobilité/.test(l.label)), 'moins de 11 salariés : pas dû');
  const none = await computePayslip({ period: '2026-11', company: { headcount: 15, at_rate: 1.2 }, employee: emp(), vars: {} });
  const big = await computePayslip({ period: '2026-11', company: { headcount: 15, at_rate: 1.2 }, employee: emp({ vm_rate: 2, vm_insee: '97411' }), vars: {} });
  const line = big.lines.find((l) => /Versement mobilité/.test(l.label));
  assert.equal(line.employer, 50); // 2 % de 2 500 €
  assert.ok(Math.abs(big.totals.employer - none.totals.employer - 50) < 0.02, 'pas de double compte avec les autres contributions');
  assert.equal(big.dsn.vm, 50); assert.equal(big.dsn.vm_insee, '97411');
  // Récapitulatif des cotisations : le versement mobilité est versé à l'Urssaf
  assert.equal(C.recap([{ slip: big }]).detail.find((d) => /mobilité/.test(d.label)).org, 'urssaf');
});

test('taxe sur les salaires : taux de La Réunion, prorata TVA, franchise et décote, apprentis exonérés', async () => {
  const slip = await computePayslip({ period: '2026-11', company: { headcount: 5, at_rate: 1.2 }, employee: emp(), vars: {} });
  assert.equal(TS.monthly({ tva_regime: 'assujetti' }, slip), null);
  const full = TS.monthly({ tva_regime: 'non' }, slip);
  assert.equal(full.rate, 2.95); assert.equal(full.amount, Math.round(full.base * 2.95) / 100);
  assert.equal(TS.monthly({ tva_regime: 'partiel', tva_ratio: 40 }, slip).amount, Math.round(full.base * 0.6 * 2.95) / 100);
  assert.equal(TS.monthly({ tva_regime: 'non' }, slip, { contract_type: 'APPRENTISSAGE' }).amount, 0);
  assert.equal(TS.annual(1000).due, 0);
  assert.equal(TS.annual(1600).due, Math.round((1600 - 0.75 * 440) * 100) / 100);
  assert.equal(TS.annual(5000).due, 5000);
  assert.equal(TS.rhythm(12000), 'mensuel'); assert.equal(TS.rhythm(5000), 'trimestriel'); assert.equal(TS.rhythm(100), 'annuel');
});

test('versement mobilité et taxe sur les salaires de bout en bout : site, paie, DSN, comptabilité', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const site = (await call('POST', '/api/sites', { name: 'Nord', address: '12 rue Juliette Dodu, Saint-Denis', lat: -20.89, lng: 55.45 })).data;
  assert.equal(site.commune_insee, '97411', 'commune reconnue dans l\'adresse');
  assert.equal((await call('PUT', `/api/sites/${site.id}/vm`, { commune_insee: '97411', vm_rate: '5' })).status, 400);
  await call('PUT', `/api/sites/${site.id}/vm`, { commune_insee: '97411', vm_rate: '2,0' });
  assert.equal((await call('GET', '/api/sites')).data[0].aom, 'CINOR (Nord)');
  for (let i = 0; i < 12; i++) await call('POST', '/api/employees', { first_name: `P${i}`, last_name: 'Test', start_date: '2020-01-06', base_salary: '2000', weekly_hours: 35, site_id: site.id });
  await call('PUT', '/api/paie/settings', { tva_regime: 'non' });
  await call('POST', '/api/paie/2026-11/run', {});
  const p = (await call('GET', '/api/paie/2026-11')).data.rows[0];
  const d = (await call('GET', `/api/paie/2026-11/${p.employee_id}`)).data;
  const slip = d.lines ? d : p;
  assert.ok((slip.lines || []).some((l) => /Versement mobilité \(2 %\)/.test(l.label)), JSON.stringify({ lines: (slip.lines || []).map((l) => l.label), w: p.warnings }));
  assert.ok(p.totals.taxe_salaires > 0);
  const ts = (await call('GET', '/api/taxe-salaires/2026')).data;
  assert.equal(ts.rate, 2.95); assert.ok(ts.gross > 0); assert.ok(ts.gross > 1200 ? ts.due > 0 : ts.due === 0, 'franchise sous 1 200 €');
  const j = (await call('GET', '/api/compta/2026-11/ecritures')).data;
  assert.ok(j.lines.some((l) => l.account === '631100') && j.lines.some((l) => l.account === '447000'));
  assert.ok(Math.abs(j.lines.reduce((s, l) => s + l.debit - l.credit, 0)) < 0.01, 'écritures équilibrées');
});
