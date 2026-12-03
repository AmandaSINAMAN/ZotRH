'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('CFP : seuil de 11 franchi depuis moins de 5 ans → 0,55 % (loi PACTE), expliqué', async (t) => {
  const server = createApp(openDb(':memory:'), { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r.json(); };
  await call('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  for (let i = 0; i < 14; i++) await call('POST', '/api/employees', { first_name: `P${i}`, last_name: `Nom${i}`, start_date: '2023-01-02', base_salary: '2000' });
  let e = await call('GET', '/api/effectif?year=2026');
  assert.equal(e.cfp.rate, 0.55, JSON.stringify(e.cfp)); assert.match(e.cfp.reason, /PACTE/); assert.equal(e.cfp.estimated, true);
  assert.ok(e.retained < 11);
  // Effectifs officiels : 11 ou plus de 2021 à 2025 → 1 %
  await call('PUT', '/api/effectif', { years: { 2020: 12, 2021: 12, 2022: 12, 2023: 14, 2024: 14, 2025: 14 } });
  e = await call('GET', '/api/effectif?year=2026');
  assert.equal(e.cfp.rate, 1); assert.equal(e.cfp.estimated, false);
});
