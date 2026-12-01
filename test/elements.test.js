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
