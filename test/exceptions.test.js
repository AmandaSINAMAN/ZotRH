'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { forEmployee } = require('../src/lib/timepolicy');

test('exception individuelle : règle de l\'entreprise sauf pour les salariés cochés', async (t) => {
  assert.equal(forEmployee({ overtime_mode: 'rcc', punch_mode: 'validation' }, {}).overtime_mode, 'rcc');
  assert.equal(forEmployee({ overtime_mode: 'rcc' }, { overtime_mode_override: 'pay' }).overtime_mode, 'pay');
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-01T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('PUT', '/api/company', { overtime_mode: 'rcc', punch_mode: 'validation', punch_modes: ['free', 'validation'], overtime_modes: ['pay', 'rcc'] });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  const K = (await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06' })).data;
  assert.equal((await call('PUT', '/api/time-rules/exceptions', { overtime: [L.id], punch: [K.id] })).status, 200);
  let x = (await call('GET', '/api/time-rules/exceptions')).data;
  const row = (id) => x.employees.find((e) => e.id === id);
  assert.equal(row(L.id).overtime_mode_override, 'pay');
  assert.equal(row(K.id).punch_mode_override, 'free');
  assert.equal(row(K.id).overtime_mode_override, null);
  assert.equal((await call('GET', `/api/rcc?employee_id=${L.id}`)).data.overtime_mode, 'pay', 'Léa payée');
  assert.equal((await call('GET', `/api/rcc?employee_id=${K.id}`)).data.overtime_mode, 'rcc', 'Kévin suit la règle');
  // Si la règle générale devient « payées », l'exception de Léa n'a plus lieu d'être
  await call('PUT', '/api/company', { overtime_mode: 'pay' });
  x = (await call('GET', '/api/time-rules/exceptions')).data;
  assert.equal(row(L.id).overtime_mode_override, null);
  // Passage individuel en repos compensateur : le compteur démarre le jour de l'exception
  await call('PUT', '/api/time-rules/exceptions', { overtime: [K.id], punch: [] });
  assert.equal(db.prepare('SELECT rcc_since FROM employees WHERE id = ?').get(K.id).rcc_since, '2026-12-01');
  assert.equal((await call('GET', `/api/rcc?employee_id=${K.id}`)).data.since, '2026-12-01');
});

test('règles par salarié écrites en clair ; une entreprise qui ne paie jamais les heures sup n\'a pas ce choix', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b && JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  // Heures sup uniquement en repos : aucune personne ne peut être « payée »
  await call('PUT', '/api/company', { overtime_mode: 'rcc', overtime_modes: ['rcc'] });
  await call('PUT', '/api/time-rules/exceptions', { rows: [{ id: L.id, overtime: 'pay', proposal: 'inform' }] });
  let x = (await call('GET', '/api/time-rules/exceptions')).data;
  assert.equal(x.overtime_both, false);
  assert.equal(x.employees.find((e) => e.id === L.id).overtime_mode_override, null);
  assert.equal(x.employees.find((e) => e.id === L.id).proposal_mode_override, 'inform');
  // Les deux pratiqués : choix par salarié
  await call('PUT', '/api/company', { overtime_mode: 'rcc', overtime_modes: ['pay', 'rcc'] });
  await call('PUT', '/api/time-rules/exceptions', { rows: [{ id: L.id, overtime: 'pay', proposal: 'approval', anysite: true }] });
  x = (await call('GET', '/api/time-rules/exceptions')).data;
  const lea = x.employees.find((e) => e.id === L.id);
  assert.equal(lea.overtime_mode_override, 'pay'); assert.equal(lea.proposal_mode_override, null); assert.equal(lea.punch_anysite, 1);
  // Retour à un seul traitement : les choix individuels disparaissent
  await call('PUT', '/api/company', { overtime_mode: 'rcc', overtime_modes: ['rcc'] });
  x = (await call('GET', '/api/time-rules/exceptions')).data;
  assert.equal(x.employees.find((e) => e.id === L.id).overtime_mode_override, null);
});
