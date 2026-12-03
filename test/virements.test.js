'use strict';
process.env.ZOTRH_DATA_KEY = '7'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('virements : double validation par un second administrateur, invalidée si les montants changent', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: (r.headers.get('content-type') || '').includes('json') ? await r.json() : await r.text() };
  }; };
  const PW = 'Zt-essai-2026!';
  const owner = client();
  await owner('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'O', lastName: 'Wner', email: 'o@d.re', password: PW });
  await owner('PUT', '/api/company', { iban: 'FR7630006000011234567890189', bic: 'AGRIFRPP' });
  const E = (await owner('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', iban: 'FR7630004000031234567890143' })).data;
  await owner('POST', `/api/employees/${E.id}/iban-confirme`, {});
  await owner('PUT', '/api/payroll/2026-11', { items: [{ employee_id: E.id, net: '1500' }] });

  let r = await owner('PUT', '/api/payroll-dual', { enabled: true, password: PW });
  assert.equal(r.status, 400, 'il faut deux administrateurs');

  const A = (await owner('POST', '/api/employees', { first_name: 'Alice', last_name: 'Adm', start_date: '2025-01-06' })).data;
  await owner('POST', `/api/employees/${A.id}/account`, { email: 'a@d.re', password: PW, role: 'admin' });
  const alice = client(); await alice('POST', '/api/login', { email: 'a@d.re', password: PW });

  r = await owner('PUT', '/api/payroll-dual', { enabled: true, password: 'faux' });
  assert.equal(r.status, 401);
  r = await owner('PUT', '/api/payroll-dual', { enabled: true, password: PW });
  assert.equal(r.status, 200);

  const pay = { executionDate: '2026-11-30', password: PW, reviewed: true };
  r = await owner('POST', '/api/payroll/2026-11/sepa', pay);
  assert.equal(r.status, 400, 'pas de paiement sans validation');
  assert.match(r.data.error, /second administrateur/);

  r = await owner('POST', '/api/payroll/2026-11/approval', pay);
  assert.equal(r.status, 201);
  const id = r.data.id;
  r = await owner('POST', `/api/payroll/2026-11/approval/${id}/approve`, { password: PW });
  assert.equal(r.status, 403, 'on ne valide pas son propre virement');

  r = await alice('GET', '/api/payroll/2026-11/controle');
  assert.equal(r.data.dual.request.status, 'pending');
  r = await alice('POST', `/api/payroll/2026-11/approval/${id}/approve`, { password: PW });
  assert.equal(r.status, 200);
  r = await owner('POST', '/api/payroll/2026-11/sepa', pay);
  assert.equal(r.status, 200, 'payable une fois validé');

  // Un montant modifié après validation : la validation tombe
  await owner('PUT', '/api/payroll/2026-11', { items: [{ employee_id: E.id, net: '1900' }] });
  r = await owner('GET', '/api/payroll/2026-11/controle');
  assert.equal(r.data.dual.request.stale, true);
  r = await owner('POST', '/api/payroll/2026-11/sepa', pay);
  assert.equal(r.status, 400);
  assert.match(r.data.error, /changé depuis la validation/);
});
