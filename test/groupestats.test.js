'use strict';
process.env.ZOTRH_DATA_KEY = 'b7'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('vue gérant : visites médicales comme le Suivi RH (stagiaires exclus), fins de contrat détaillées', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-03T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  db.prepare("UPDATE employees SET medical_visit_date = '2026-01-10'").run();
  const a = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2024-01-08' })).data;
  await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Essai', start_date: '2026-09-01', end_date: '2026-12-31', contract_type: 'CDD', cdd_reason: 'surcroit' });
  await call('POST', '/api/employees', { first_name: 'Inès', last_name: 'Exemple', start_date: '2026-11-03', end_date: '2027-01-10', contract_type: 'STAGE' });
  // Léa : visite cochée « faite » dans le Suivi RH
  db.prepare("INSERT INTO employee_records (company_id, employee_id, kind, category, title, status) VALUES (1, ?, 'checklist', 'medecine', 'Visite médicale', 'ok')").run(a.id);
  const g = (await call('GET', '/api/group/overview')).data;
  const c = g.companies?.[0];
  assert.ok(c, JSON.stringify(g).slice(0, 300));
  assert.equal(c.medical_todo, 1, 'seul Kévin : Léa faite au Suivi RH, stagiaire exclue');
  assert.equal(c.cdd_ending, 2);
  assert.deepEqual(c.ending_detail, { cdd: 1, apprentissage: 0, stage: 1 });
});
