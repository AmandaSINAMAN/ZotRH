'use strict';
process.env.ZOTRH_DATA_KEY = '7a'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('paie : remise à zéro des bulletins non validés (mois, sélection, tous les mois)', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2025-01-06', base_salary: '2500', weekly_hours: 35 })).data;
  const P = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2025-01-06', base_salary: '2200', weekly_hours: 35 })).data;
  const count = (per) => db.prepare(`SELECT COUNT(*) AS n FROM payslips WHERE employee_id IN (?, ?)${per ? ' AND period = ?' : ''}`).get(L.id, P.id, ...(per ? [per] : [])).n;
  await call('POST', '/api/paie/2026-11/run', {});
  await call('POST', '/api/paie/2026-12/run', {});
  assert.equal(count('2026-11'), 2); assert.equal(count('2026-12'), 2);

  // Un seul salarié coché, un seul mois
  let r = await call('POST', '/api/paie/2026-12/clear', { employee_ids: [L.id] });
  assert.equal(r.status, 200);
  assert.equal(count('2026-12'), 1); assert.equal(count('2026-11'), 2);

  // Un bulletin validé n'est jamais effacé
  db.prepare("UPDATE payslips SET status = 'validated' WHERE employee_id = ? AND period = '2026-11'").run(P.id);
  r = await call('POST', '/api/paie/2026-12/clear', { all_periods: true });
  assert.equal(r.status, 200); assert.ok(r.data.kept_validated >= 1);
  assert.equal(count(), 1);
  assert.equal(db.prepare("SELECT status FROM payslips WHERE employee_id = ? AND period = '2026-11'").get(P.id).status, 'validated');
});
