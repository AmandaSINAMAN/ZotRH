'use strict';
process.env.ZOTRH_DATA_KEY = '5'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const CP = require('../src/lib/conges');
const { computePayslip } = require('../src/lib/payroll');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('congés payés : période de référence et indemnité la plus favorable', async () => {
  assert.deepEqual(CP.refPeriod('2026-08'), { start: '2025-06-01', end: '2026-05-31', firstPeriod: '2025-06', lastPeriod: '2026-05' });
  assert.equal(CP.refPeriod('2026-03').start, '2024-06-01');
  const hourly = 2000 / (35 * 52 / 12);
  // Maintien : 5 jours ouvrables = 29,17 h au taux horaire
  const m = CP.indemnity({ cpDays: 5, hourly, weekly: 35, refGross: 22000, refDays: 30 });
  assert.equal(m.method, 'maintien'); assert.equal(m.dixieme, 366.67);
  // Primes sur la période de référence : le dixième devient plus favorable
  const d = CP.indemnity({ cpDays: 5, hourly, weekly: 35, refGross: 30000, refDays: 30 });
  assert.equal(d.method, 'dixieme'); assert.equal(d.amount, 500);

  const company = { headcount: 5, at_rate: 1.2 };
  const employee = { base_salary_cents: 200000, weekly_hours: 35, contract_type: 'CDI', start_date: '2020-01-01', pas_rate: 0 };
  const base = await computePayslip({ period: '2026-08', company, employee, vars: {} });
  const same = await computePayslip({ period: '2026-08', company, employee, vars: { cp_days: 5, cp_ref: { gross: 22000, days: 30, complete: true } } });
  assert.ok(Math.abs(same.brut - base.brut) < 0.02, 'maintien : brut inchangé');
  assert.equal(same.totals.conges.method, 'maintien');
  const more = await computePayslip({ period: '2026-08', company, employee, vars: { cp_days: 5, cp_ref: { gross: 30000, days: 30, complete: true } } });
  assert.ok(Math.abs(more.brut - (base.brut + 500 - m.maintien)) < 0.05, 'dixième : différence ajoutée au brut');
  assert.ok(more.gross.some((g) => /règle du dixième/.test(g.label)));
  const unknown = await computePayslip({ period: '2026-08', company, employee, vars: { cp_days: 5 } });
  assert.ok(unknown.warnings.some((w) => /base de la période de référence inconnue/.test(w)));
});

test('congés payés : reprise de la période de référence dans la fiche du salarié', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06', base_salary: '2000', weekly_hours: 35 })).data;
  assert.equal((await call('PUT', `/api/employees/${L.id}`, { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06', cp_ref_start: '2025-06-15' })).status, 400);
  const u = await call('PUT', `/api/employees/${L.id}`, { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06', cp_ref_start: '2025-06-01', cp_ref_gross: '30000', cp_ref_days: 30, leave_balance_days: 20 });
  assert.equal(u.status, 200);
  await call('POST', '/api/leaves', { employee_id: L.id, type: 'CP', start_date: '2026-08-03', end_date: '2026-08-07' }).then(async (r) => { assert.equal(r.status, 201, JSON.stringify(r.data)); const dd = await call('POST', `/api/leaves/${r.data.id}/decide`, { status: 'approved' }); assert.equal(dd.status, 200, JSON.stringify(dd.data)); });
  const slip = (await call('PUT', `/api/paie/2026-08/${L.id}`, { vars: { reset: true } })).data;
  assert.equal(slip.vars.cp_days, 5);
  assert.equal(slip.vars.cp_ref.source, 'reprise');
  assert.equal(slip.totals.conges.method, 'dixieme');
});
