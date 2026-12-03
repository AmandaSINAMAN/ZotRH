'use strict';
process.env.ZOTRH_DATA_KEY = '7'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('documents RH générés : entretien à signer, avertissement à accuser réception, classés au coffre-fort', async (t) => {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Camille', lastName: 'RH', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2023-01-02', job_title: 'Chargée de recrutement' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  let r = await admin('POST', `/api/suivi/${L.id}/generate`, { template: 'entretien_professionnel', date: '2026-11-20', answers: { "Souhaits d'évolution": 'Évoluer vers un poste de responsable — formation management.' } });
  assert.equal(r.status, 201); assert.equal(r.data.action, 'sign');
  const entretienDoc = r.data.document_id;
  r = await admin('POST', `/api/suivi/${L.id}/generate`, { template: 'avertissement', date: '2026-11-25', answers: { 'Motifs (faits précis et dates)': 'Retards répétés les 3, 10 et 17 novembre 2026.' } });
  assert.equal(r.data.action, 'ack');
  assert.equal((await admin('POST', `/api/suivi/${L.id}/generate`, { template: 'avertissement', date: '2026-11-25', answers: {} })).status, 400);
  // Le dossier relie le document à l'entretien et à la note
  const d = (await admin('GET', `/api/suivi/${L.id}`)).data;
  assert.ok(d.records.some((x) => x.kind === 'interview' && x.document_id === entretienDoc));
  assert.ok(d.records.some((x) => x.kind === 'note' && x.category === 'avertissement' && x.document_id));
  assert.equal(d.interview.last, '2026-11-20', 'l\'entretien généré compte pour l\'échéance');
  // La salariée le voit dans son coffre-fort, l'ouvre, puis signe
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  const docs = (await lea('GET', '/api/documents')).data;
  assert.equal(docs.filter((x) => x.action).length, 2);
  r = await lea('GET', `/api/documents/${entretienDoc}/file`);
  assert.equal(r.data.subarray(0, 5).toString(), '%PDF-');
  r = await lea('POST', `/api/documents/${entretienDoc}/action`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' });
  assert.equal(r.status, 200); assert.equal(r.data.proof.type, 'Signature électronique simple');
});
