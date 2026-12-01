'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { computePayslip } = require('../src/lib/payroll');

test('éléments variables dans le bulletin : avantage en nature, acompte, titres-restaurant, kilomètres', async () => {
  const company = { headcount: 5, at_rate: 1.2, tr_value_cents: 900, tr_employer_pct: 50, km_rate: 0.5 };
  const employee = { base_salary_cents: 200000, weekly_hours: 35, contract_type: 'CDI', start_date: '2024-01-01', pas_rate: 0 };
  const base = await computePayslip({ period: '2026-11', company, employee, vars: {} });
  const s = await computePayslip({ period: '2026-11', company, employee, vars: { aen_cents: 10000, advance_cents: 30000, meal_count: 10, km: 100 } });
  assert.ok(s.gross.some((g) => g.label === 'Avantage en nature' && g.amount === 100));
  assert.ok(s.brut > base.brut, 'avantage en nature soumis à cotisations');
  assert.equal(s.totals.km_amount, 50);
  assert.equal(s.totals.meals, 45); // 10 titres × 9 € × 50 % de part salariale
  assert.equal(s.totals.advance, 300);
  const expected = Math.round((s.totals.net_before_tax - s.totals.pas + 50 - 100 - 300 - 45) * 100) / 100;
  assert.equal(s.totals.net_paid, expected);
});

test('catalogue des éléments de paie : traitement selon le type (gain, heures majorées, non soumis, retenue)', async () => {
  const company = { headcount: 5, at_rate: 1.2, tr_value_cents: 900, tr_employer_pct: 50, km_rate: 0.5 };
  const employee = { base_salary_cents: 151667, weekly_hours: 35, contract_type: 'CDI', start_date: '2024-01-01', pas_rate: 0 };
  const base = await computePayslip({ period: '2026-11', company, employee, vars: {} });
  const items = [
    { label: "Prime d'objectifs", treatment: 'brut', unit: '€', value: 200 },
    { label: 'Majoration des heures de nuit', treatment: 'brut', unit: 'h', value: 10, rate_pct: 25 }, // 10 h × 10 €/h × 25 % = 25 €
    { label: 'Prime de panier', treatment: 'frais', unit: 'nb', value: 4, unit_value: 7.5 }, // 30 €
    { label: 'Saisie sur salaire', treatment: 'retenue_net', unit: '€', value: 50 },
    { label: 'Retenue pour grève', treatment: 'retenue_brut', unit: '€', value: 40 },
    { label: 'Prime sans montant', treatment: 'brut', unit: 'nb', value: 2 },
  ];
  const s = await computePayslip({ period: '2026-11', company, employee, vars: { items } });
  assert.ok(s.gross.some((g) => g.label === "Prime d'objectifs" && g.amount === 200));
  assert.ok(s.gross.some((g) => g.label === 'Majoration des heures de nuit' && Math.abs(g.amount - 25) < 0.02));
  assert.ok(s.gross.some((g) => g.label === 'Retenue pour grève' && g.amount === -40));
  assert.ok(Math.abs(s.brut - (base.brut + 200 + 25 - 40)) < 0.05);
  assert.equal(s.totals.expenses, 30); assert.equal(s.totals.advance, 50);
  assert.ok(s.warnings.some((w) => /Prime sans montant/.test(w)));
});

test('abonnement de transport : 50 % pris en charge, prorata sous le mi-temps, ligne détaillée sur le bulletin', async () => {
  const PI = require('../src/lib/payitems');
  const company = { headcount: 5, at_rate: 1.2 };
  const abo = (v, rate) => ({ label: 'Abonnement de transport en commun (prise en charge obligatoire)', treatment: 'frais', unit: 'abo', value: v, rate_pct: rate });
  const full = { base_salary_cents: 200000, weekly_hours: 35, contract_type: 'CDI', start_date: '2024-01-01', pas_rate: 0 };
  const s = await computePayslip({ period: '2026-11', company, employee: full, vars: { items: [abo(60, 50)] } });
  assert.equal(s.totals.expenses, 30);
  assert.equal(s.totals.expense_lines[0].amount, 30);
  assert.match(s.totals.expense_lines[0].label, /50 % de 60,00 €/);
  const part = { ...full, base_salary_cents: 70000, weekly_hours: 14 };
  const p = await computePayslip({ period: '2026-11', company, employee: part, vars: { items: [abo(60, 50)] } });
  assert.equal(p.totals.expenses, 24); // 30 € × 14 h / 17,5 h
  const more = await computePayslip({ period: '2026-11', company, employee: full, vars: { items: [abo(60, 75)] } });
  assert.equal(more.totals.expenses, 45);
  assert.ok(more.warnings.some((w) => /au-delà de 50 %/.test(w)));
  assert.equal(PI.amountOf(PI.companyItems({}).byCode.transport, 60, 10, 20), 30);
  assert.equal(PI.amountOf(PI.companyItems({}).byCode.transport, 60, 10, 10), Math.round(3000 * 10 / 17.5) / 100);
  const pdf = await require('../src/lib/bulletin').renderBulletin({ slip: s, company: { name: 'Démo', siret: '00000000000011' }, employee: { ...full, first_name: 'Léa', last_name: 'Test', job_title: 'Formatrice' } });
  assert.ok(pdf.length > 1000);
});
