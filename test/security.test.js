'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('cloisonnement : vue salarié d\'un administrateur, clé des QR codes jamais transmise', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, h = {}) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...h }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json().catch(() => null) };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const site = (await call('POST', '/api/sites', { name: 'Nord', lat: -20.9, lng: 55.5 })).data;
  await call('POST', `/api/sites/${site.id}/qr/rotate`);
  const sites = (await call('GET', '/api/sites')).data;
  assert.ok(sites.every((x) => !('qr_secret' in x)), 'clé de signature jamais transmise');
  const perso = { 'X-ZotRH-View': 'perso' };
  assert.equal((await call('GET', '/api/employees')).status, 200);
  for (const u of ['/api/employees', '/api/registre', '/api/contrats', '/api/mutuelle/admin', '/api/paie/2026-11', '/api/alerts', '/api/audit']) {
    assert.ok([403, 404].includes((await call('GET', u, undefined, perso)).status), `${u} refusé en vue salarié`);
  }
  assert.equal((await call('GET', '/api/me', undefined, perso)).data.user.role, 'employee', 'le serveur répond comme à un salarié');
  assert.equal((await call('GET', '/api/me')).data.user.role, 'admin');
});
