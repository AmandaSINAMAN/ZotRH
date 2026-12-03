'use strict';
process.env.ZOTRH_DATA_KEY = 'c'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { computePayslip } = require('../src/lib/payroll');

const company = { at_rate: 1.25, lodeom_bareme: 'compétitivité', headcount: 17, mutuelle_cents: 5554, mutuelle_employer_pct: 50, prev_employer_pct: 0.97, prev_employee_pct: 0.97, prev_employer_pct_t2: 1.435, prev_employee_pct_t2: 1.435 };

// Montants inspirés de bulletins réels d'un organisme de formation (IDCC 1516), sans aucune donnée nominative.
test('moteur de paie : résultats de référence', async () => {
  const cdi = await computePayslip({ period: '2026-11', company, employee: { contract_type: 'CDI', weekly_hours: 35, base_salary_cents: 209247, start_date: '2022-01-03', mutuelle: 'a_traiter', pas_rate: 0 } });
  assert.ok(Math.abs(cdi.totals.net_before_tax - 1634.13) <= 0.05, `net CDI ${cdi.totals.net_before_tax}`);
  assert.ok(Math.abs(cdi.totals.net_taxable - 1694.34) <= 0.05, `imposable ${cdi.totals.net_taxable}`);
  assert.ok(cdi.totals.lodeom > 660 && cdi.totals.lodeom < 680, 'LODEOM barème compétitivité');
  assert.equal(cdi.parameters.smic_hourly, 12.31);
  // Au-delà du plafond : tranche 2 (retraite complémentaire, prévoyance). Valeur de non-régression.
  const haut = await computePayslip({ period: '2026-11', company, employee: { contract_type: 'CDI', weekly_hours: 35, base_salary_cents: 650000, start_date: '2020-01-06', mutuelle: 'adherent', pas_rate: 2.1 } });
  assert.ok(Math.abs(haut.totals.net_before_tax - 5053.62) <= 0.05, `net au-delà du plafond ${haut.totals.net_before_tax}`);
  assert.equal(haut.totals.lodeom, 0, 'au-delà du seuil de sortie : pas de LODEOM');
  const ancien = await computePayslip({ period: '2026-11', company, employee: { contract_type: 'APPRENTISSAGE', weekly_hours: 35, base_salary_cents: 201713, start_date: '2024-09-02', mutuelle: 'adherent', pas_rate: 0 } });
  assert.ok(Math.abs(ancien.totals.net_before_tax - 1908.47) <= 0.05, `apprenti ancien régime ${ancien.totals.net_before_tax}`);
  assert.match(ancien.regime, /79 %/);
  const entree = await computePayslip({ period: '2026-11', company, employee: { contract_type: 'APPRENTISSAGE', weekly_hours: 35, base_salary_cents: 80283, start_date: '2026-11-04', mutuelle: 'adherent', pas_rate: 0 }, vars: { entry_exit_hours: 11.67 } });
  assert.ok(Math.abs(entree.totals.net_before_tax - 706.10) <= 0.05, `entrée en cours de mois ${entree.totals.net_before_tax}`);
  // Stagiaires : franchise de 4,50 € par heure de présence, cotisations sur l'excédent seulement
  const stage = await computePayslip({ period: '2026-11', company, employee: { contract_type: 'STAGE', weekly_hours: 140 * 12 / 52, base_salary_cents: 70000, start_date: '2026-09-01' }, vars: { absence_hours_unpaid: 14 } });
  assert.equal(stage.brut, 630); assert.equal(stage.dsn.excess, 63);
  assert.equal(stage.totals.net_before_tax, 619.39); assert.equal(stage.totals.net_taxable, 621.19);
  const petit = await computePayslip({ period: '2026-11', company, employee: { contract_type: 'STAGE', weekly_hours: 56 * 12 / 52, base_salary_cents: 25200, start_date: '2026-09-01' } });
  assert.equal(petit.totals.net_before_tax, 252); assert.equal(petit.lines.length, 0, 'sous la franchise : aucune cotisation');
  const bas = await computePayslip({ period: '2026-11', company, employee: { contract_type: 'STAGE', weekly_hours: 35, base_salary_cents: 50000, start_date: '2026-09-01' } });
  assert.ok(bas.warnings.some((w) => /minimum légal/.test(w)), 'gratification sous le minimum signalée');
  const neutre = await computePayslip({ period: '2026-11', company, employee: { contract_type: 'CDI', weekly_hours: 35, base_salary_cents: 300000, start_date: '2022-01-03', mutuelle: 'a_traiter' } });
  assert.ok(neutre.totals.pas_neutral && neutre.totals.pas > 0, 'taux neutre appliqué');
  assert.ok(neutre.warnings.some((w) => /taux neutre/.test(w)));
});

test('écran paie : calcul, correction, PDF, comparaison, validation, veille', async (t) => {
  const fakeFetch = async (url) => ({ ok: true, status: 200, json: async () => (String(url).includes('modele-social') ? { version: '99.0.0' } : {}) });
  const db = openDb(':memory:');
  const server = createApp(db, { fetchImpl: fakeFetch, now: () => new Date('2026-12-02T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type = 'application/json') => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type, Cookie: cookie }, body: b === undefined ? undefined : (type === 'application/json' ? JSON.stringify(b) : b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900052', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('PUT', '/api/company', { apply_ccn: '1516' });
  let r = await call('PUT', '/api/paie/settings', { at_rate: 1.25, lodeom_bareme: 'compétitivité', mutuelle_euros: 55.54, mutuelle_employer_pct: 50, prev_employer_pct: 0.97, prev_employee_pct: 0.97, address: '1 rue Fictive, 97400 Saint-Denis', ape: '8559A' });
  assert.equal(r.status, 200);
  const e = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', matricule: '000101', start_date: '2022-01-03', base_salary: '2092.47', pas_rate: 0 })).data;
  assert.equal(e.base_salary_cents, 209247);
  r = await call('POST', '/api/paie/2026-11/run');
  assert.ok(r.data.computed >= 1);
  let list = (await call('GET', '/api/paie/2026-11')).data;
  let row = list.rows.find((x) => x.employee_id === e.id);
  assert.equal(row.status, 'draft');
  assert.ok(Math.abs(row.totals.net_before_tax - 1634.13) <= 0.05);
  // Correction par la RH : prime de 100 €
  r = await call('PUT', `/api/paie/2026-11/${e.id}`, { vars: { bonus_cents: 10000, pas_rate: 0 } });
  assert.equal(r.data.brut, 2192.47);
  r = await call('GET', `/api/paie/2026-11/${e.id}/pdf`);
  assert.equal(r.data.subarray(0, 5).toString(), '%PDF-');
  // Comparaison avec un bulletin « actuel » (PDF fictif)
  const doc = await PDFDocument.create(); const f = await doc.embedFont(StandardFonts.Helvetica);
  const pg = doc.addPage([595, 842]);
  ['Matricule 000101', 'Salaire Brut 2192.47', 'Net à payer avant impôt sur le revenu 1700.00', 'Net Imposable: 1760.00'].forEach((l, i) => pg.drawText(l.replace('à', 'a').replace('ô', 'o'), { x: 40, y: 800 - i * 20, size: 10, font: f }));
  // Les polices standard ne gèrent pas tous les accents : on garde une version sans accent du libellé
  const pdfBuf = Buffer.from(await doc.save());
  r = await call('POST', '/api/paie/2026-11/compare', pdfBuf, 'application/pdf');
  assert.equal(r.status, 200);
  // Validation impossible en mode paie à blanc, possible en production
  r = await call('POST', '/api/paie/2026-11/validate');
  assert.equal(r.status, 400); assert.match(r.data.error, /paie à blanc/);
  await call('PUT', '/api/paie/settings', { payroll_live: true });
  r = await call('POST', '/api/paie/2026-11/validate');
  assert.ok(r.data.validated >= 1);
  const docs = (await call('GET', '/api/documents?scope=all')).data;
  assert.ok(docs.some((d) => d.employee_id === e.id && d.kind === 'bulletin' && d.period === '2026-11'), 'bulletin déposé au coffre-fort');
  const nets = (await call('GET', '/api/payroll/2026-11')).data;
  assert.ok(nets.find((n) => n.employee_id === e.id).net_cents > 0, 'net transmis au virement');
  r = await call('PUT', `/api/paie/2026-11/${e.id}`, { vars: {} });
  assert.equal(r.status, 400, 'bulletin validé non modifiable');
  // Veille réglementaire
  const v = (await call('GET', '/api/veille')).data;
  assert.equal(v.engine.latest, '99.0.0');
  assert.ok(v.alerts.some((a) => /Mise à jour réglementaire/.test(a.title)));
  assert.ok(v.alerts.some((a) => /1er janvier 2027/.test(a.title)));
  assert.equal(v.parameters.current.smic_hourly, 12.31);
});
