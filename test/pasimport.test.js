'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { fromNormed } = require('../src/routes/pasimport');

test('taux de prélèvement à la source : compte rendu normé ou tableau, aperçu puis mise à jour', async (t) => {
  // Lecture du format normé (données fictives) : NIR, nom, prénom, taux
  const crm = ["S10.G00.00.001,'DGFIP'", "S21.G00.30.001,'2950197411001'", "S21.G00.30.002,'HOARAU'", "S21.G00.30.004,'Léa'", "S21.G00.50.006,'7.50'",
    "S21.G00.30.001,'1880597411002'", "S21.G00.30.002,'PAYET'", "S21.G00.30.004,'Kévin'", "S21.G00.50.006,'0.00'"].join('\n');
  assert.deepEqual(fromNormed(crm).map((p) => [p.last_name, p.rate]), [['HOARAU', 7.5], ['PAYET', 0]]);

  const db = openDb(':memory:');
  const server = createApp(db).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, ct = 'application/json') => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': ct, Cookie: cookie }, body: b === undefined ? undefined : (ct === 'application/json' ? JSON.stringify(b) : b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'motdepasse123' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', pas_rate: 3 })).data;
  await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06' });
  const p = (await call('POST', '/api/pas/import', crm, 'text/plain')).data;
  assert.equal(p.changes, 2); assert.equal(p.unmatched, 0);
  assert.ok(!JSON.stringify(p).includes('2950197411001'), 'aucun n° de sécurité sociale renvoyé');
  assert.equal(p.rows.find((r) => r.name.startsWith('Hoarau')).old_rate, 3);
  assert.deepEqual((await call('POST', `/api/pas/import/${p.token}/apply`)).data, { updated: 2 });
  assert.equal(db.prepare('SELECT pas_rate FROM employees WHERE id = ?').get(L.id).pas_rate, 7.5);
  // Tableau simple
  const p2 = (await call('POST', '/api/pas/import', 'Nom;Prénom;Taux\nHoarau;Léa;8,1\nInconnu;Zoé;2\n', 'text/csv')).data;
  assert.equal(p2.changes, 1); assert.equal(p2.unmatched, 1);
  assert.equal((await call('POST', '/api/pas/import', 'rien à lire', 'text/plain')).status, 400);
});
