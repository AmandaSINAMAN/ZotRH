'use strict';
process.env.ZOTRH_DATA_KEY = 'e1'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/lib/effectif');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const cdi = (start, extra = {}) => ({ start_date: start, contract_type: 'CDI', weekly_hours: 35, active: 1, ...extra });

test('effectif Sécurité sociale : moyenne annuelle, prorata, exclusions, règle des 5 ans', () => {
  // Temps partiel au prorata ; apprentis, contrat de professionnalisation, contrat aidé, stagiaire exclus
  const emps = [cdi('2020-01-01'), cdi('2020-01-01', { weekly_hours: 17.5 }), cdi('2020-01-01', { contract_type: 'APPRENTISSAGE' }),
    cdi('2020-01-01', { contract_type: 'CDD', cdd_reason: 'Contrat de professionnalisation' }), cdi('2020-01-01', { contract_type: 'CDD', cdd_reason: 'Contrat aidé (parcours emploi compétences)' }), cdi('2020-01-01', { contract_type: 'STAGE' })];
  assert.equal(E.monthly(emps, 2025, 6).effectif, 1.5);
  // Entrée en juillet : comptée à partir de la fin juillet ; sortie au 15 mars : plus comptée fin mars
  assert.equal(E.annual([cdi('2025-07-10')], 2025), 1, 'mois sans salarié exclus de la moyenne');
  assert.equal(E.annual([cdi('2020-01-01'), cdi('2020-01-01', { end_date: '2025-03-15' })], 2025), 1.17);
  // Seuil de 11 atteint depuis 2023 seulement : pas encore applicable, effectif retenu plafonné à 10
  const twelve = Array.from({ length: 12 }, () => cdi('2023-01-01'));
  let r = E.compute(twelve, 2026);
  assert.equal(r.base, 12); assert.equal(r.retained, 10);
  assert.deepEqual(r.seuils[0], { seuil: 11, reached: true, years_reached: 3, applies: false, from_year: 2028 });
  // Effectifs officiels saisis pour les années passées : 5 ans au-dessus de 11 → le seuil s'applique
  r = E.compute(twelve, 2026, { 2021: 11.4, 2022: 12 });
  assert.equal(r.seuils[0].applies, true); assert.equal(r.retained, 12);
  // Une année sous le seuil fait repartir le délai
  r = E.compute(twelve, 2026, { 2021: 12, 2022: 12, 2023: 10.5 });
  assert.equal(r.seuils[0].years_reached, 2); assert.equal(r.retained, 10);
});

test('effectif : API et saisie des effectifs officiels', async (t) => {
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00'), noTimers: true }).listen(0);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(url + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  for (let i = 0; i < 12; i++) await call('POST', '/api/employees', { first_name: `P${i}`, last_name: 'T', start_date: '2024-01-08' });
  let e = (await call('GET', '/api/effectif')).data;
  assert.equal(e.seuils[0].reached, true); assert.equal(e.seuils[0].applies, false); assert.equal(e.retained, 10);
  assert.equal((await call('PUT', '/api/effectif', { years: { 2022: 'abc' } })).status, 400);
  e = (await call('PUT', '/api/effectif', { years: { 2021: '11,5', 2022: '12', 2023: '12' } })).data;
  assert.equal(e.years[2021].source, 'officiel'); assert.equal(e.seuils[0].applies, true);
});
