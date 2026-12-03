'use strict';
process.env.ZOTRH_DATA_KEY = '5'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('export des variables pour Openpaye : nom de fichier, matricule, colonnes renommables, absences', async (t) => {
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-11-27T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : await r.text(), headers: r.headers };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const e = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', matricule: '000101', start_date: '2025-01-06', base_salary: '2100' })).data;
  const l = (await call('POST', '/api/leaves', { employee_id: e.id, type: 'MALADIE', start_date: '2026-11-02', end_date: '2026-11-03' })).data;
  await call('POST', `/api/leaves/${l.id}/decide`, { status: 'approved' });
  await call('POST', '/api/paie/2026-11/run');
  await call('PUT', `/api/paie/2026-11/${e.id}`, { vars: { bonus_cents: 15000, expenses_cents: 4500 } });
  let r = await call('GET', '/api/variables/openpaye?period=2026-11&check=1');
  assert.equal(r.data.filename, 'extractpayroll_2026-11.csv');
  assert.deepEqual(r.data.missing_matricule, ['A B'], 'le compte administrateur sans matricule est signalé');
  await call('PUT', '/api/export-mapping', { maladie_days: 'MALNP', bonus: 'Prime exceptionnelle' });
  r = await call('GET', '/api/variables/openpaye?period=2026-11');
  assert.match(r.headers.get('content-disposition'), /extractpayroll_2026-11\.csv/);
  const [head, ...rows] = r.data.replace(/^﻿/, '').trim().split('\r\n');
  const cols = head.split(';');
  assert.ok(cols.includes('Matricule') && cols.includes('MALNP') && cols.includes('Prime exceptionnelle'));
  const lea = rows.map((x) => x.split(';')).find((x) => x[0] === '000101');
  assert.equal(lea[cols.indexOf('MALNP')], '2', '2 jours d\'arrêt maladie');
  assert.equal(lea[cols.indexOf('Prime exceptionnelle')], '150');
  assert.equal(lea[cols.indexOf('Frais professionnels')], '45');
});
