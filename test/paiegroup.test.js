'use strict';
process.env.ZOTRH_DATA_KEY = '7a'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('variables : saisie groupée pour plusieurs salariés, tout ou rien', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2025-01-06', base_salary: '2500', weekly_hours: 35 })).data;
  const P = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2025-01-06', base_salary: '2200', weekly_hours: 35 })).data;
  const n = () => db.prepare('SELECT COUNT(*) AS n FROM var_items').get().n;
  // Une valeur invalide : rien n'est enregistré pour personne
  assert.equal((await call('POST', '/api/varsuivi/2026-12/items/batch', { employee_ids: [L.id, P.id], items: [{ kind: 'prime', value: 'abc' }] })).status, 400);
  assert.equal(n(), 0);
  const r = await call('POST', '/api/varsuivi/2026-12/items/batch', { employee_ids: [L.id, P.id], items: [{ kind: 'prime', value: '150' }, { kind: 'participation_aen', value: '20', recurring: true }] });
  assert.equal(r.status, 201); assert.equal(r.data.employees, 2); assert.equal(r.data.ids.length, 4);
  const d = (await call('GET', '/api/varsuivi/2026-12')).data;
  for (const id of [L.id, P.id]) assert.equal(d.rows.find((x) => x.employee_id === id).items.length, 2);
  // Élément « tous les mois » reporté pour chacun
  const j = (await call('GET', '/api/varsuivi/2027-01')).data;
  for (const id of [L.id, P.id]) assert.deepEqual(j.rows.find((x) => x.employee_id === id).items.map((i) => i.kind), ['participation_aen']);
  // Salarié d'une autre entreprise : refusé
  assert.notEqual((await call('POST', '/api/varsuivi/2026-12/items/batch', { employee_ids: [L.id, 999999], items: [{ kind: 'prime', value: '10' }] })).status, 201);
});
