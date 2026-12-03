'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test("compte d'administration retiré des salariés : la fiche vide disparaît, le compte reste administrateur", async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'Amanda', lastName: 'Sinaman', email: 'rh@d.re', password: 'Zt-essai-2026!', profile: 'rh' });
  const real = (await call('POST', '/api/employees', { first_name: 'Amanda', last_name: 'SINAMAN', start_date: '2024-06-24' })).data;
  const groups = (await call('GET', '/api/employees/doublons')).data;
  const admin = groups[0].find((e) => e.account);
  assert.ok(admin && admin.id !== real.id);
  const r = await call('POST', `/api/employees/${admin.id}/retirer-admin`);
  assert.equal(r.status, 200, JSON.stringify(r.data)); assert.equal(r.data.removed, true);
  assert.equal((await call('GET', '/api/employees/doublons')).data.length, 0);
  const me = (await call('GET', '/api/me')).data;
  assert.equal(me.user.role, 'admin'); assert.ok(!me.employee);
  assert.ok((await call('GET', '/api/employees')).data.some((e) => e.id === real.id));
  assert.equal((await call('POST', `/api/employees/${real.id}/retirer-admin`)).status, 400, 'fiche sans compte d\'administration');
});
