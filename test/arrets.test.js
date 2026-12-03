'use strict';
process.env.ZOTRH_DATA_KEY = '9'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../src/lib/arrets');
const { computePayslip } = require('../src/lib/payroll');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('arrêt maladie : carences, maintien légal ou conventionnel, IJSS', () => {
  const legal = { idcc: null, sick_rules: JSON.stringify({ mode: 'legal' }) };
  // 3 ans d'ancienneté, règle légale : 7 jours de carence, puis 30 j à 90 % et 30 j à 66,66 %
  const s = A.chainSchedule({ kind: 'maladie', start: '2026-03-02', end: '2026-05-10', employeeStart: '2023-01-02', company: legal });
  assert.equal(s.days.filter((d) => d.secu === 'carence').length, 3);
  assert.equal(s.days.slice(0, 7).every((d) => d.pct === 0), true);
  assert.equal(s.days[7].pct, 90);
  assert.equal(s.days.filter((d) => d.pct === 90).length, 30);
  assert.equal(s.days.filter((d) => d.pct === 66.66).length, 30);
  // Moins d'un an : pas de maintien employeur
  assert.equal(A.chainSchedule({ kind: 'maladie', start: '2026-03-02', end: '2026-03-20', employeeStart: '2025-09-01', company: legal }).eligible, false);
  // 12 ans d'ancienneté : 30 + 2 × 10 = 50 jours par période
  assert.deepEqual(A.legalRule(12).phases.map((p) => p.days), [50, 50]);
  // Convention 1516 : 100 % pendant 30 jours dès le 1er jour (carence employeur 0, réglable), plus favorable qu'un court arrêt légal
  const ccn = A.chainSchedule({ kind: 'maladie', start: '2026-03-02', end: '2026-03-15', employeeStart: '2023-01-02', company: { idcc: '1516' } });
  assert.equal(ccn.rule.key, 'ccn'); assert.equal(ccn.days[0].pct, 100);
  // Arrêt long : la règle légale (90 % puis 66,66 % sur 60 jours) devient plus favorable que 30 jours à 100 %
  const long = A.chainSchedule({ kind: 'maladie', start: '2026-03-02', end: '2026-06-30', employeeStart: '2023-01-02', company: { idcc: '1516' } });
  assert.equal(long.rule.key, 'legal');
  // Jours déjà indemnisés sur 12 mois : ils réduisent les droits
  const used = A.chainSchedule({ kind: 'maladie', start: '2026-03-02', end: '2026-03-31', employeeStart: '2023-01-02', company: { idcc: '1516' }, used: { legal: 0, ccn: 25 } });
  assert.equal(used.days.filter((d) => d.pct === 100).length <= 5 || used.rule.key === 'legal', true);
  // Accident du travail : pas de carence (Sécurité sociale ni employeur), IJSS 60 % puis 80 % après 28 jours
  const at = A.chainSchedule({ kind: 'accident_travail', start: '2026-03-02', end: '2026-04-30', employeeStart: '2023-01-02', company: legal });
  assert.equal(at.days[0].secu, 'ij'); assert.equal(at.days[0].pct, 90); assert.equal(at.days[27].ijRate, 0.6); assert.equal(at.days[28].ijRate, 0.8);
  // IJSS maladie : 50 % de (3 salaires / 91,25), plafonné à 1,4 SMIC
  const ij = A.ijssDaily({ kind: 'maladie', prevGross: [2000, 2000, 2000], smicHourly: 11.88, pmss: 4005 });
  assert.equal(ij.daily, Math.round(6000 / 91.25 * 0.5 * 100) / 100);
  const capped = A.ijssDaily({ kind: 'maladie', prevGross: [9000, 9000, 9000], smicHourly: 11.88, pmss: 4005 });
  assert.ok(Math.abs(capped.base - 3 * 1.4 * 11.88 * 151.67 / 91.25) < 0.02);
  // Découpage d'un mois : heures maintenues sur les jours ouvrables, IJSS sur les jours calendaires après carence
  const f = A.periodFigures({ days: ccn.days, from: '2026-03-01', to: '2026-03-31', perDay: 35 / 6, ij, overrideDaily: null });
  assert.equal(f.ij_days, 11); assert.equal(f.carence_secu, 3);
  assert.equal(f.phases[0].pct, 100); assert.equal(f.phases[0].days, 12); // 14 jours dont 2 dimanches
});

test('bulletin : maintien par taux, avec ou sans subrogation', async () => {
  const company = { headcount: 5, at_rate: 1.2 };
  const employee = { base_salary_cents: 200000, weekly_hours: 35, contract_type: 'CDI', start_date: '2020-01-01', pas_rate: 0 };
  const vars = { sick_hours: 70, sick_phases: [{ pct: 90, hours: 35 }, { pct: 66.66, hours: 35 }], ijss_cents: 30000, ijss_net_cents: 27990, ij_days: 10 };
  const hourly = 2000 / (35 * 52 / 12);
  const no = await computePayslip({ period: '2026-03', company, employee, vars });
  const compl = no.gross.find((g) => /Complément employeur/.test(g.label));
  assert.ok(Math.abs(compl.amount - (35 * hourly * 0.9 + 35 * hourly * 0.6666 - 300)) < 0.05);
  assert.equal(no.totals.ijss_net, 0);
  const sub = await computePayslip({ period: '2026-03', company, employee, vars: { ...vars, subrogation: 1 } });
  assert.ok(sub.gross.some((g) => /IJ|Indemnités journalières/.test(g.label) && g.amount === -300));
  assert.equal(sub.totals.ijss_net, 279.9);
  assert.ok(sub.totals.net_taxable > no.totals.net_taxable, 'IJSS subrogées imposables');
});

test('arrêts de travail : déclaration par le salarié, validation, prolongation, paie et alertes', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await admin('PUT', '/api/company', { apply_ccn: '1516' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2022-01-03', base_salary_cents: 200000, weekly_hours: 35 })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await lea('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });

  // Le salarié déclare son arrêt et joint son avis : en attente de validation
  const d = await lea('POST', '/api/arrets', { kind: 'maladie', start_date: '2026-03-02', end_date: '2026-03-13' });
  assert.equal(d.status, 201); assert.equal(d.data.status, 'pending');
  const doc = await lea('POST', `/api/arrets/${d.data.id}/document`, Buffer.from('%PDF-1.4 avis'), 'application/pdf');
  assert.equal(doc.status, 201);
  assert.equal((await lea('POST', `/api/arrets/${d.data.id}/confirm`)).status, 403);
  let alerts = (await admin('GET', '/api/alerts')).data;
  assert.ok((alerts.alerts || alerts).some((x) => /arrêt\(s\) de travail/.test(x.title)));
  assert.equal((await admin('POST', `/api/arrets/${d.data.id}/confirm`)).status, 200);

  // Chevauchement refusé ; prolongation acceptée
  assert.equal((await admin('POST', '/api/arrets', { employee_id: L.id, kind: 'maladie', start_date: '2026-03-10', end_date: '2026-03-20' })).status, 400);
  const p = await admin('POST', '/api/arrets', { employee_id: L.id, kind: 'maladie', parent_id: d.data.id, start_date: '2026-03-14', end_date: '2026-03-27' });
  assert.equal(p.status, 201);
  const det = (await admin('GET', `/api/arrets/${p.data.id}`)).data;
  assert.equal(det.chain.days, 26); assert.equal(det.prolongation, true);
  assert.equal(det.segments[0].secu, 'ij', 'pas de nouvelle carence pour une prolongation');
  assert.ok(det.checklist.some((x) => x.key === 'dsn'));

  // L'absence apparaît dans les congés, et la paie reprend le maintien
  const leaves = (await admin('GET', `/api/leaves?employee_id=${L.id}`)).data;
  assert.ok((leaves.leaves || leaves).some((l) => l.type === 'MALADIE' && l.status === 'approved'));
  await admin('PUT', `/api/arrets/${d.data.id}`, { ijss_daily: '30', subrogation: true });
  await admin('POST', '/api/paie/2026-03/run', {});
  const slip = (await admin('PUT', `/api/paie/2026-03/${L.id}`, { vars: { reset: true } })).data;
  const sv = slip.vars || {};
  assert.ok(Array.isArray(sv.sick_phases) && sv.sick_phases[0].pct === 100);
  assert.equal(sv.subrogation, 1);
  assert.equal(sv.ijss_cents, 23 * 3000, '26 jours - 3 jours de carence, à 30 €');

  // Signalement DSN fait : la démarche n'est plus à faire
  await admin('PUT', `/api/arrets/${d.data.id}`, { dsn_signaled_at: '2026-03-04' });
  assert.ok((await admin('GET', `/api/arrets/${d.data.id}`)).data.checklist.find((x) => x.key === 'dsn').done);
  // Le salarié voit ses arrêts, sans le détail des démarches de l'employeur
  const mine = (await lea('GET', '/api/arrets')).data.arrets;
  assert.equal(mine.length, 2); assert.equal(mine[0].checklist, undefined);
  // Annulation de l'arrêt initial : la prolongation et l'absence disparaissent
  assert.equal((await admin('DELETE', `/api/arrets/${d.data.id}`)).data.cancelled, 2);
  const after = (await admin('GET', `/api/leaves?employee_id=${L.id}`)).data;
  assert.ok(!(after.leaves || after).some((l) => l.type === 'MALADIE'));
  // Réglages : règle personnalisée
  assert.equal((await admin('PUT', '/api/arrets-settings', { mode: 'custom', phases: [] })).status, 400);
  assert.equal((await admin('PUT', '/api/arrets-settings', { mode: 'custom', carence_days: 3, phases: [{ days: 60, pct: 100 }], subrogation: true })).data.mode, 'custom');
});
