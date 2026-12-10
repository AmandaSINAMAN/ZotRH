'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('simulateur : brut → net et coût, net → brut, minimum apprenti ; indicateurs RH', async (t) => {
  const server = createApp(openDb(':memory:'), { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const a = (await call('POST', '/api/simulateur', { mode: 'brut', amount: '2000', contract_type: 'CDI' })).data;
  assert.equal(a.brut, 2000); assert.ok(a.net_before_tax > 1400 && a.net_before_tax < 1700, JSON.stringify(a));
  assert.ok(a.employer_cost > 2000); assert.equal(a.annual.brut, 24000);
  const n = (await call('POST', '/api/simulateur', { mode: 'net', amount: String(a.net_before_tax), contract_type: 'CDI' })).data;
  assert.ok(Math.abs(n.brut - 2000) < 1, `brut retrouvé ${n.brut}`);
  const ap = (await call('POST', '/api/simulateur', { mode: 'apprenti_min', contract_type: 'APPRENTISSAGE', age: 19, apprentice_year: 1 })).data;
  assert.equal(ap.apprentice.pct, 43); assert.ok(Math.abs(ap.brut - ap.smic_month * 0.43) < 0.02);
  // Prime, avantage en nature (soumis puis déduit du net), participation du salarié et impôt à la source
  const v = (await call('POST', '/api/simulateur', { mode: 'brut', amount: '2500', prime: '100', aen: '300', retenue_net: '200', pas_rate: '3', contract_type: 'CDI' })).data;
  assert.equal(v.brut, 2900); assert.equal(v.base, 2500); assert.equal(v.aen, 300); assert.equal(v.retenue_net, 200);
  assert.ok(Math.abs(v.pas - Math.round(v.net_taxable * 3) / 100) < 0.02, JSON.stringify(v));
  assert.ok(Math.abs(v.net_paid - (v.net_before_tax - 300 - 200 - v.pas)) < 0.02);
  assert.ok(Math.abs(v.employer_cash_cost - (v.employer_cost - 500)) < 0.02);
  const vn = (await call('POST', '/api/simulateur', { mode: 'net', amount: String(v.net_before_pas), prime: '100', aen: '300', retenue_net: '200', contract_type: 'CDI' })).data;
  assert.ok(Math.abs(vn.base - 2500) < 1, `salaire de base retrouvé ${vn.base}`);
  assert.equal((await call('POST', '/api/simulateur', { mode: 'brut', amount: '2000', pas_rate: '90' })).status, 400);
  // Réglages affichés et prévoyance en montant fixe
  let reg = (await call('GET', '/api/simulateur/reglages')).data;
  assert.ok(reg.find((x) => x.key === 'prevoyance' && !x.ok));
  assert.ok(reg.find((x) => x.key === 'vm' && x.ok && /non dû/.test(x.value)), 'versement mobilité non dû sous 11 salariés');
  assert.ok(reg.find((x) => x.key === 'pas'), 'contrôle du taux d\'impôt');
  await call('PUT', '/api/paie/settings', { prev_employee_euros: '30,60', prev_employer_euros: '30,60', mutuelle_euros: '55.54', mutuelle_employer_pct: '50' });
  reg = (await call('GET', '/api/simulateur/reglages')).data;
  assert.match(reg.find((x) => x.key === 'prevoyance').value, /30,60/); assert.match(reg.find((x) => x.key === 'mutuelle').value, /salarié 27,77 €, employeur 27,77 €/);
  const fx = (await call('POST', '/api/simulateur', { mode: 'brut', amount: '2000', contract_type: 'CDI' })).data;
  const pv = fx.lines.find((l) => /Prévoyance/.test(l.label));
  assert.equal(pv.employee, 30.6); assert.equal(pv.employer, 30.6);
  // Indicateurs
  await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06', birth_date: '1990-05-01' });
  const i = (await call('GET', '/api/indicateurs')).data;
  assert.equal(i.months.length, 12); assert.ok(i.kpis.headcount >= 1); assert.ok(i.kpis.seniority > 2);
  assert.ok(i.by_contract.length >= 1);
});
