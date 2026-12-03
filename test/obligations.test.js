'use strict';
process.env.ZOTRH_DATA_KEY = 'f'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const O = require('../src/lib/obligations');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('grille de salaires : lecture, minimum applicable, temps partiel, SMIC', () => {
  const p = O.parseGrid('A1 ; Employé débutant ; 1 850,00 €\nA2;1900\n\nB1\t2 050,50');
  assert.deepEqual(p.rows.map((r) => [r.level, r.amount]), [['A1', 1850], ['A2', 1900], ['B1', 2050.5]]);
  assert.equal(p.rows[0].label, 'Employé débutant');
  assert.ok(O.parseGrid('A1 ; pas un montant').errors.length);
  const grid = [{ level: 'B1', amount_cents: 205050, effective_date: '2026-01-01' }, { level: 'B1', amount_cents: 200000, effective_date: '2025-01-01' }, { level: 'A1', amount_cents: 2220000, effective_date: null }];
  assert.equal(O.minimumFor(grid, 'b1', '2026-06-01').monthly, 2050.5);
  assert.equal(O.minimumFor(grid, 'B1', '2025-06-01').monthly, 2000, 'grille en vigueur à la date');
  assert.equal(O.minimumFor(grid, 'A1', '2026-06-01', 'annuel').monthly, 1850, 'montant annuel ramené au mois');
  const smic = 1823;
  const ok = O.checkSalary({ employee: { base_salary_cents: 210000, weekly_hours: 35, classification: 'B1', contract_type: 'CDI' }, grid, date: '2026-06-01', smicMonthly: smic });
  assert.deepEqual(ok.issues, []);
  const low = O.checkSalary({ employee: { base_salary_cents: 120000, weekly_hours: 24, classification: 'B1', contract_type: 'CDI' }, grid, date: '2026-06-01', smicMonthly: smic });
  assert.equal(low.full_time, 1750); // 1 200 € pour 24 h = 1 750 € pour 35 h
  assert.equal(low.issues.length, 2, 'sous le SMIC et sous le minimum');
  assert.match(O.checkSalary({ employee: { base_salary_cents: 250000, weekly_hours: 35, classification: 'Z9', contract_type: 'CDI' }, grid, date: '2026-06-01', smicMonthly: smic }).issues[0], /absente de la grille/);
  assert.equal(O.checkSalary({ employee: { base_salary_cents: 90000, weekly_hours: 35, contract_type: 'APPRENTISSAGE' }, grid, date: '2026-06-01', smicMonthly: smic }), null, 'apprenti : barème propre');
});

test('obligations selon l\'effectif, échéances et entretiens professionnels', () => {
  const small = O.calendar({ headcount: 9, today: '2026-12-02' });
  assert.equal(small.find((x) => x.key === 'cse').status, 'a_surveiller', 'seuil de 11 proche');
  assert.equal(small.find((x) => x.key === 'index').status, 'non_concerne');
  assert.equal(small.find((x) => x.key === 'duerp').status, 'a_faire');
  const done = { duerp: { date: '2025-11-01' }, cse: { date: '2024-01-10' } };
  const mid = O.calendar({ headcount: 15, done, today: '2026-12-02' });
  assert.equal(mid.find((x) => x.key === 'duerp').status, 'a_faire', 'mise à jour annuelle dépassée à partir de 11 salariés');
  assert.equal(mid.find((x) => x.key === 'cse').status, 'a_jour'); assert.equal(mid.find((x) => x.key === 'cse').due, '2028-01-10');
  assert.equal(O.calendar({ headcount: 8, done, today: '2026-12-02' }).find((x) => x.key === 'duerp').status, 'a_jour', 'sous 11 salariés : pas de mise à jour annuelle imposée');
  const ent = O.entretiensStatus([{ id: 1, first_name: 'A', last_name: 'B', start_date: '2023-01-01' }, { id: 2, first_name: 'C', last_name: 'D', start_date: '2025-06-01' }, { id: 3, first_name: 'E', last_name: 'F', start_date: '2020-01-01' }],
    { 3: '2025-05-01' }, '2026-12-02');
  assert.deepEqual(ent.overdue.map((x) => x.employee_id), [1]);
});

test('obligations et grille : API, alerte, avertissement sur le bulletin', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await call('PUT', '/api/grille', { text: 'B1 ; nimporte' })).status, 400);
  await call('PUT', '/api/grille', { text: 'B1 ; Formateur ; 2 400,00', unit: 'mensuel', effective_date: '2026-01-01' });
  assert.equal((await call('GET', '/api/grille')).data.rows[0].amount, 2400);
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06', base_salary: '2200', weekly_hours: 35, classification: 'B1' })).data;
  const ctl = (await call('GET', '/api/grille/controle')).data.find((x) => x.employee_id === L.id);
  assert.match(ctl.issues[0], /minimum conventionnel du niveau B1/);
  const slip = (await call('PUT', `/api/paie/2026-11/${L.id}`, { vars: { reset: true } })).data;
  assert.ok(slip.warnings.some((w) => /Salaire minimum : salaire inférieur au minimum conventionnel/.test(w)));
  let o = (await call('GET', '/api/obligations')).data;
  assert.equal(o.items.find((x) => x.key === 'duerp').status, 'a_faire');
  assert.ok((await call('GET', '/api/alerts')).data.some((a) => /Document unique/.test(a.title)));
  assert.equal((await call('PUT', '/api/obligations/duerp', { date: '2099-01-01' })).status, 400, 'date future refusée');
  await call('PUT', '/api/obligations/duerp', { date: '2026-11-15', note: 'Mis à jour avec la médecine du travail' });
  o = (await call('GET', '/api/obligations')).data;
  assert.equal(o.items.find((x) => x.key === 'duerp').status, 'a_jour');
  assert.ok(!(await call('GET', '/api/alerts')).data.some((a) => /Document unique/.test(a.title)));
});
