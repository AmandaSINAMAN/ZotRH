'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('matériel : remise, accusé du salarié, fiche PDF, réattribution, restitution, alerte au départ', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, data: type.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()), type };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await lea('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });

  assert.equal((await admin('POST', '/api/materiel', { employee_id: L.id, title: '', category: 'ordinateur' })).status, 400);
  const pc = (await admin('POST', '/api/materiel', { employee_id: L.id, title: 'Portable Dell', category: 'ordinateur', ref: 'SN-123', value: '850,50', condition: 'Neuf', details: 'Note interne' })).data;
  assert.equal((await lea('GET', '/api/materiel')).status, 403, 'inventaire réservé à l\'administrateur');
  const mine = (await lea('GET', '/api/me/materiel')).data;
  assert.equal(mine.length, 1); assert.equal(mine[0].value, 850.5); assert.ok(!('details' in mine[0]), 'remarques internes non transmises');
  await lea('POST', `/api/me/materiel/${pc.id}/ack`);
  assert.equal((await lea('POST', `/api/me/materiel/${pc.id}/ack`)).status, 400);
  const fiche = await lea('GET', `/api/materiel/fiche/${L.id}.pdf`);
  assert.equal(fiche.status, 200); assert.equal(fiche.data.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await lea('GET', `/api/materiel/fiche/${K.id}.pdf`)).status, 403);

  // Départ dans les 30 jours : alerte « matériel à récupérer »
  await admin('POST', `/api/suivi/${L.id}/depart`, { exit_date: new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10), exit_reason: 'Démission' });
  assert.ok((await admin('GET', '/api/alerts')).data.some((a) => /Matériel à récupérer/.test(a.title)));
  // Réattribution : nouvel accusé à recueillir ; restitution datée
  await admin('PUT', `/api/materiel/${pc.id}`, { employee_id: K.id, status: 'remis' });
  let inv = (await admin('GET', '/api/materiel')).data.items;
  assert.equal(inv[0].employee_id, K.id); assert.equal(inv[0].ack_at, null);
  await admin('PUT', `/api/materiel/${pc.id}`, { status: 'restitue' });
  inv = (await admin('GET', '/api/materiel')).data.items;
  assert.ok(inv[0].returned_at);
});
