'use strict';
process.env.ZOTRH_DATA_KEY = 'b6'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('impact : indicateurs social, sociétal et environnemental calculés depuis les données', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-03T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2024-01-08', contract_type: 'CDI' });
  await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Essai', start_date: '2026-09-01', end_date: '2028-08-31', contract_type: 'APPRENTISSAGE', birth_date: '2006-05-01' });
  await call('POST', '/api/employees', { first_name: 'Inès', last_name: 'Exemple', start_date: '2026-11-03', end_date: '2027-01-30', contract_type: 'STAGE' });
  // 5 réponses au baromètre cette semaine : 3 positives
  db.prepare("INSERT INTO wellbeing_counts (company_id, week, mood, n) VALUES (1, '2026-W49', 'top', 1), (1, '2026-W49', 'bien', 2), (1, '2026-W49', 'moyen', 2)").run();
  const r = await call('GET', '/api/impact');
  assert.equal(r.status, 200);
  assert.equal(r.data.social.wellbeing.positive_pct, 60);
  assert.equal(r.data.social.wellbeing.answers, 5);
  assert.equal(r.data.societal.young_trained, 2);
  assert.equal(r.data.societal.apprentices, 1); assert.equal(r.data.societal.interns, 1);
  assert.ok(r.data.societal.hires >= 1);
  assert.equal(typeof r.data.environmental.sheets_avoided, 'number');
});
