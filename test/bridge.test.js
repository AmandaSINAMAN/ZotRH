'use strict';
process.env.ZOTRH_DATA_KEY = 'e'.repeat(64);
process.env.BRIDGE_CLIENT_ID = 'test-id';
process.env.BRIDGE_CLIENT_SECRET = 'test-secret';
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

// Bridge simulé : banques, création et lecture de demande de paiement
function fakeBridge() {
  const calls = [];
  let status = 'CREA';
  const json = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
  const impl = async (url, init) => {
    calls.push({ url, init });
    assert.equal(init.headers['Client-Id'], 'test-id');
    assert.equal(init.headers['Bridge-Version'], '2025-01-15');
    if (url.includes('/v3/providers')) {
      return json({ resources: [
        { id: 574, name: 'Demo bank', capabilities: ['bulk_payment'], payment_metadata: { nb_max_transactions: 100, provider_environments: ['sandbox'] } },
        { id: 999, name: 'Banque sans groupé', capabilities: ['single_payment'], payment_metadata: {} },
      ], pagination: { next_uri: null } });
    }
    if (url.endsWith('/v3/payment/payment-requests') && init.method === 'POST') {
      return json({ id: 'pr_123', status: 'CREA', consent_url: 'https://bank.example/consent/pr_123' });
    }
    if (url.includes('/v3/payment/payment-requests/pr_123')) {
      status = 'PDNG';
      return json({ id: 'pr_123', status, transactions: [{ client_reference: 'SAL-2026-11-2', status, amount: 1500.5 }] });
    }
    return json({ errors: [{ code: 'not_found' }] }, 404);
  };
  return { impl, calls };
}

test('banque connectée : choix de la banque, paiement groupé, suivi du statut', async (t) => {
  const fb = fakeBridge();
  const server = createApp(openDb(':memory:'), { fetchImpl: fb.impl }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b && JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    return { status: r.status, data: await r.json() };
  };
  await call('POST', '/api/signup', { companyName: 'Réunion Démo', firstName: 'A', lastName: 'B', email: 'a@b.re', password: 'Zt-essai-2026!' });
  const e = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2026-01-05', iban: 'FR7630006000011234567890189' })).data;

  let r = await call('GET', '/api/bank/providers');
  assert.deepEqual(r.data.map((p) => p.name), ['Demo bank'], 'seules les banques compatibles virement groupé');
  r = await call('PUT', '/api/bank/provider', { provider_id: 999 });
  assert.equal(r.status, 400);
  r = await call('PUT', '/api/bank/provider', { provider_id: 574 });
  assert.equal(r.data.provider.name, 'Demo bank');

  r = await call('POST', '/api/payroll/2026-11/bank-payment', {});
  assert.equal(r.status, 401, 'mot de passe redemandé avant tout virement');
  r = await call('POST', '/api/payroll/2026-11/bank-payment', { password: 'Zt-essai-2026!' });
  assert.equal(r.status, 400, 'aucun net à payer');
  await call('PUT', '/api/payroll/2026-11', { items: [{ employee_id: e.id, net: '1500,50' }] });
  r = await call('POST', '/api/payroll/2026-11/bank-payment', { executionDate: '2026-11-30', password: 'Zt-essai-2026!' });
  assert.equal(r.status, 400, 'RIB nouveau : à confirmer auprès du salarié');
  assert.match(r.data.error, /Léa Hoarau/);
  r = await call('GET', '/api/payroll/2026-11/controle');
  assert.equal(r.data.to_confirm.length, 1);
  await call('POST', `/api/employees/${e.id}/iban-confirme`, { how: 'appel' });
  r = await call('POST', '/api/payroll/2026-11/bank-payment', { executionDate: '2026-11-30', password: 'Zt-essai-2026!' });
  assert.equal(r.status, 201);
  assert.equal(r.data.consent_url, 'https://bank.example/consent/pr_123');
  const sent = JSON.parse(fb.calls.find((c) => c.init.method === 'POST').init.body);
  assert.equal(sent.provider_id, 574);
  assert.equal(sent.transactions[0].amount, 1500.5);
  assert.equal(sent.transactions[0].beneficiary.iban, 'FR7630006000011234567890189');
  assert.equal(sent.transactions[0].execution_date, '2026-11-30');
  assert.match(sent.callback_url, /\/bridge\/retour$/);

  r = await call('POST', '/api/payroll/2026-11/bank-payment', { password: 'Zt-essai-2026!' });
  assert.equal(r.status, 400, 'pas de double paiement des salaires du même mois');

  r = await call('GET', '/api/payroll/2026-11/bank-payments');
  assert.equal(r.data[0].status, 'PDNG');
  assert.match(r.data[0].status_label, /Validé par la banque/);
});
