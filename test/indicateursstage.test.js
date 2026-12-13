'use strict';
process.env.ZOTRH_DATA_KEY = 'b4'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('indicateurs : les stagiaires apparaissent dans la répartition par contrat, sans compter dans l\'effectif', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2024-01-08', contract_type: 'CDI' });
  const s1 = (await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Essai', start_date: '2026-11-03', end_date: '2027-01-30', contract_type: 'STAGE' })).data;
  const s2 = (await call('POST', '/api/employees', { first_name: 'Inès', last_name: 'Exemple', start_date: '2026-10-01', end_date: '2027-02-27', contract_type: 'STAGE' })).data;
  assert.ok(s2.id, JSON.stringify(s2));
  db.prepare('UPDATE employees SET hors_effectif = 1 WHERE id = ?').run(s2.id);
  const old = (await call('POST', '/api/employees', { first_name: 'Ancien', last_name: 'Stage', start_date: '2026-01-05', end_date: '2026-03-05', contract_type: 'STAGE' })).data;
  assert.ok(s1.id && old.id);
  const d = (await call('GET', '/api/indicateurs')).data;
  const stage = d.by_contract.find((r) => r.label === 'Stage');
  assert.ok(stage, 'ligne Stage présente');
  assert.equal(stage.n, 2, 'stagiaires en cours, y compris hors effectif ; stage terminé exclu');
  assert.deepEqual(stage.names, ['Inès Exemple', 'Kévin Essai']);
  assert.equal(d.interns_outside, 2, 'un stagiaire n\'est pas un salarié : jamais dans l\'effectif');
  assert.equal(d.kpis.headcount, d.by_contract.reduce((s, r) => s + r.n, 0) - 2, "les stagiaires ne comptent pas dans l'effectif");
  // Détail nom par nom, et stagiaires absents des arrivées / départs
  assert.ok(d.details.present.some((x) => x.name === 'Léa TESTA'));
  assert.ok(!d.details.present.some((x) => /Essai|Exemple/.test(x.name)));
  assert.ok(!d.details.entries.some((x) => /Essai|Exemple|Stage/.test(x.name)) && !d.details.exits.some((x) => /Stage/.test(x.name)));
  // Fiche en double repérée ; CDD comptés à part
  await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2026-06-01', end_date: '2026-08-31', contract_type: 'CDD' });
  const d2 = (await call('GET', '/api/indicateurs')).data;
  assert.deepEqual(d2.details.duplicates, ['Léa TESTA']);
  assert.equal(d2.details.cdd_entries, 1); assert.equal(d2.details.cdd_exits, 1);
  assert.equal(typeof d2.details.legal_headcount, 'number');
});
