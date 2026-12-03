'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('registre unique du personnel : ordre, stagiaires, titre de travail, sorties de plus de 5 ans, exports', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-01T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, type: ct, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Camille', lastName: 'Admin', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const admin = (await call('GET', '/api/employees')).data[0];
  await call('PUT', `/api/employees/${admin.id}`, { start_date: '2020-03-02', job_title: 'Gérante', classification: 'Cadre' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', job_title: 'Formatrice', weekly_hours: 28 })).data;
  const S = (await call('POST', '/api/employees', { first_name: 'Noé', last_name: 'Payet', start_date: '2026-11-02', end_date: '2027-01-29', contract_type: 'STAGE', job_title: 'Assistant communication' })).data;
  const old = (await call('POST', '/api/employees', { first_name: 'Ancien', last_name: 'Salarié', start_date: '2015-01-05', job_title: 'Formateur' })).data;
  db.prepare("UPDATE employees SET active = 0, exit_date = '2020-06-30' WHERE id = ?").run(old.id);

  assert.equal((await call('PUT', `/api/employees/${L.id}/registre`, { zone: 'AUTRE', nationalite: 'Malgache' })).status, 400, 'titre de travail exigé');
  assert.equal((await call('PUT', `/api/employees/${L.id}/registre`, { zone: 'AUTRE', nationalite: 'Malgache', sexe: 'Femme', titre_type: 'Carte de séjour pluriannuelle', titre_numero: 'FIC123', titre_expire: '2027-01-15', birth_date: '1994-05-02' })).status, 200);
  await call('PUT', `/api/employees/${S.id}/registre`, { zone: 'FR', sexe: 'Homme', tuteur: 'Camille Admin' });

  const r = (await call('GET', '/api/registre')).data;
  assert.deepEqual(r.salaries.map((x) => [x.ordre, x.prenoms]), [[1, 'Camille'], [2, 'Léa']], 'ordre chronologique, sortie de plus de 5 ans retirée, stagiaire à part');
  const lea = r.salaries[1];
  assert.equal(lea.contrat, 'CDI, temps partiel');
  assert.equal(lea.titre, 'Carte de séjour pluriannuelle n° FIC123');
  assert.match(lea.alerts.join(), /à renouveler avant le 15\/01\/2027/);
  assert.deepEqual(lea.missing, ['qualification']);
  assert.deepEqual(r.stagiaires.map((x) => [x.prenoms, x.tuteur, x.nationalite]), [['Noé', 'Camille Admin', 'Française']]);
  const raw = db.prepare('SELECT registre_enc FROM employees WHERE id = ?').get(L.id).registre_enc;
  assert.ok(!raw.includes('FIC123'), 'chiffré');
  assert.ok(!('registre_enc' in (await call('GET', `/api/employees/${L.id}`)).data), 'jamais renvoyé avec la fiche');

  const csv = await call('GET', '/api/registre?format=csv');
  assert.match(csv.type, /text\/csv/);
  assert.match(csv.data.toString(), /"Stagiaires";"1";"Payet";"";"Noé"/);
  const pdf = await call('GET', '/api/registre?format=pdf');
  assert.equal(pdf.data.subarray(0, 5).toString(), '%PDF-');
});
