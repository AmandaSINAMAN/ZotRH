'use strict';
process.env.ZOTRH_DATA_KEY = 'e5'.repeat(32);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('matériel : bons de remise et de restitution signés et rangés ; historiques mutuelle et éléments de paie', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-hist-'));
  process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const url = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(url + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2024-01-08', job_title: 'Formatrice' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2024-01-08' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });

  // Remise : bon de remise à signer, dossier « Matériel » ; la signature vaut accusé de réception
  let r = await admin('POST', '/api/materiel', { employee_id: L.id, category: 'ordinateur', title: 'Ordinateur portable', ref: 'SN1', value: '850', date: '2026-12-01' });
  assert.equal(r.status, 201); assert.ok(r.data.document_id);
  const itemId = r.data.id;
  let docs = (await lea('GET', '/api/documents')).data;
  const bon = docs.find((d) => d.id === r.data.document_id);
  assert.equal(bon.kind, 'materiel'); assert.equal(bon.folder, 'Matériel'); assert.equal(bon.action, 'sign'); assert.match(bon.title, /Bon de remise - Ordinateur portable/);
  const pdf = (await lea('GET', `/api/documents/${bon.id}/file`)).data;
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await lea('POST', `/api/documents/${bon.id}/action`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' })).status, 200);
  assert.ok((await lea('GET', '/api/me/materiel')).data.find((m) => m.id === itemId).ack_at, 'réception confirmée par la signature');
  // Sans bon (reprise d'un matériel déjà remis)
  assert.equal((await admin('POST', '/api/materiel', { employee_id: L.id, title: 'Badge', bon: false })).data.document_id, null);
  // Restitution : bon de restitution
  r = await admin('PUT', `/api/materiel/${itemId}`, { status: 'restitue', returned_at: '2026-12-09' });
  assert.ok(r.data.document_id);
  docs = (await lea('GET', '/api/documents')).data;
  assert.match(docs.find((d) => d.id === r.data.document_id).title, /Bon de restitution/);
  // Changement de statut sans détention (restitué → hors service) : pas de nouveau bon
  assert.equal((await admin('PUT', `/api/materiel/${itemId}`, { status: 'hs' })).data.document_id, null);
  // Réattribution : bon de remise pour le nouveau détenteur
  r = await admin('POST', '/api/materiel', { employee_id: L.id, title: 'Téléphone', category: 'telephone' });
  r = await admin('PUT', `/api/materiel/${r.data.id}`, { employee_id: K.id, status: 'remis' });
  assert.ok(r.data.document_id);
  const kdocs = (await admin('GET', '/api/documents?scope=all')).data.filter((d) => d.employee_id === K.id);
  assert.ok(kdocs.some((d) => /Bon de remise - Téléphone/.test(d.title)));

  // Historique mutuelle : demandes signées
  await admin('PUT', '/api/mutuelle/settings', { organisme: 'Mutuelle Fictive', champs: ['adresse'] });
  r = await lea('POST', '/api/mutuelle/requests', { kind: 'affiliation', infos: { adresse: '1 rue Fictive', cp: '97400', ville: 'Saint-Denis' } });
  await lea('POST', `/api/mutuelle/requests/${r.data.id}/sign`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' });
  const m = (await admin('GET', '/api/mutuelle/admin')).data;
  assert.equal(m.history.length, 1); assert.equal(m.history[0].kind, 'affiliation'); assert.equal(m.history[0].employee_id, L.id);

  // Historique des éléments de paie
  await admin('POST', '/api/varsuivi/2026-11/items', { employee_id: L.id, kind: 'prime', label: 'Prime exceptionnelle', value: 150 });
  await admin('POST', '/api/varsuivi/2026-12/items', { employee_id: K.id, kind: 'frais', label: 'Parking', value: 12.5, comment: 'salon' });
  const h = (await admin('GET', '/api/varsuivi/historique/elements')).data;
  assert.deepEqual(h.map((x) => [x.period, x.kind, x.treatment]), [['2026-12', 'frais', 'frais'], ['2026-11', 'prime', 'brut']]);
  assert.equal((await lea('GET', '/api/varsuivi/historique/elements')).status, 403);
});
