'use strict';
process.env.ZOTRH_DATA_KEY = '9'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('groupe de sociétés : RH commune, administrateurs par secteur, gérant en lecture seule', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (m, u, b) => {
      const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
      const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      return { status: r.status, data: await r.json() };
    };
  };
  const rh = client(), fr = client(), gerant = client();
  await rh('POST', '/api/signup', { companyName: 'Démo Réunion', siret: '11111111100011', firstName: 'Camille', lastName: 'RH', email: 'rh@d.re', password: 'Zt-essai-2026!' });
  await rh('PUT', '/api/company', { region: 'Réunion' });
  // Même SIREN : c'est un établissement, pas une société
  let r = await rh('POST', '/api/companies', { name: 'Démo Ouest', siret: '11111111100029' });
  assert.equal(r.status, 400); assert.match(r.data.error, /établissement/);
  const site = (await rh('POST', '/api/sites', { name: 'Ouest', lat: -21, lng: 55.27, siret: '11111111100029' })).data;
  assert.equal(site.siret, '11111111100029');
  r = await rh('POST', '/api/companies', { name: 'Démo France', siret: '22222222200012', region: 'France' });
  assert.equal(r.status, 201);
  const franceId = r.data.id;
  let mine = (await rh('GET', '/api/companies/mine')).data;
  assert.equal(mine.companies.length, 2);
  assert.ok(mine.group && mine.group_viewer, 'le créateur du groupe est gérant');
  const reunionId = mine.active;

  // La RH commune passe d'une société à l'autre ; les données restent séparées
  await rh('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' });
  await rh('POST', '/api/session/company', { company_id: franceId });
  let me = (await rh('GET', '/api/me')).data;
  assert.equal(me.company.name, 'Démo France'); assert.equal(me.user.role, 'admin');
  await rh('POST', '/api/employees', { first_name: 'Paul', last_name: 'Martin', start_date: '2025-02-03' });
  let emps = (await rh('GET', '/api/employees')).data;
  assert.deepEqual(emps.map((e) => e.last_name), ['Martin']);
  await rh('POST', '/api/session/company', { company_id: reunionId });
  emps = (await rh('GET', '/api/employees')).data;
  assert.ok(emps.some((e) => e.last_name === 'Hoarau') && !emps.some((e) => e.last_name === 'Martin'));

  // Administrateur du secteur France uniquement
  r = await rh('POST', '/api/group/access', { email: 'admin@d.fr', password: 'motdepasse-fr', company_id: franceId, role: 'admin' });
  assert.equal(r.status, 201);
  await fr('POST', '/api/login', { email: 'admin@d.fr', password: 'motdepasse-fr' });
  assert.equal((await fr('GET', '/api/companies/mine')).data.companies.length, 1);
  assert.deepEqual((await fr('GET', '/api/employees')).data.map((e) => e.last_name), ['Martin']);
  assert.equal((await fr('POST', '/api/session/company', { company_id: reunionId })).status, 403);
  { const o = await fr('GET', '/api/group/overview'); assert.equal(o.status, 200); assert.deepEqual(o.data.companies.map((c) => c.id), [franceId]); } // sa société seulement

  // Gérant : vue consolidée, aucun accès de gestion
  r = await rh('POST', '/api/group/access', { email: 'gerant@d.re', password: 'motdepasse-g', role: 'gerant' });
  assert.equal(r.status, 201);
  await gerant('POST', '/api/login', { email: 'gerant@d.re', password: 'motdepasse-g' });
  const ov = (await gerant('GET', '/api/group/overview')).data;
  assert.equal(ov.companies.length, 2);
  assert.equal(ov.totals.headcount, 3, 'Camille + Léa (Réunion) + Paul (France)');
  assert.deepEqual(ov.regions.map((x) => x.region).sort(), ['France', 'Réunion']);
  assert.equal((await gerant('GET', '/api/employees')).status, 403);
  assert.equal((await gerant('GET', '/api/paie/2026-11')).status, 403);
  const acc = (await rh('GET', '/api/group/access')).data;
  assert.ok(acc.viewers.some((v) => v.email === 'gerant@d.re'));
  assert.ok(acc.rows.some((x) => x.email === 'admin@d.fr' && x.company === 'Démo France'));
});
