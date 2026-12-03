'use strict';
process.env.ZOTRH_DATA_KEY = 'c9'.repeat(32);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const P = require('../src/lib/prepa');

test('brouillon du compte rendu : réponses et dossier, rappels légaux', () => {
  const d = P.draft('pro', ['Parcours depuis le dernier entretien', 'Souhaits d\'évolution', 'Formations envisagées', 'Observations du salarié'],
    { parcours: 'Nouvelles missions de tutorat', evolution: 'Devenir coordinatrice', formations: 'Titre formateur' }, { name: 'Léa Hoarau', job: 'Formatrice', start: '2022-01-03', last_pro: '2024-12-01', trainings: [{ title: 'SST', date: '2025-03-12' }] });
  assert.match(d.sections['Parcours depuis le dernier entretien'], /SST \(12\/03\/2025\)/);
  assert.match(d.sections['Parcours depuis le dernier entretien'], /tutorat/);
  assert.equal(d.sections['Souhaits d\'évolution'], 'Devenir coordinatrice');
  assert.match(d.sections['Formations envisagées'], /conseil en évolution professionnelle/);
  assert.ok(d.notes.some((n) => /L6315-1/.test(n)));
  assert.ok(P.draft('bilan6', ['Entretiens professionnels réalisés', 'Formations suivies'], {}, { pros: [] }).notes.some((n) => /3 000 €/.test(n)));
  assert.equal(P.kindOf({ id: 'r_x', name: 'Suivi de l\'apprenti' }), 'apprenti');
});

test('préparation des entretiens : envoi, réponses privées puis transmises, compte rendu validé', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-prep-'));
  process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00'), noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const url = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(url + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2024-12-02', job_title: 'Formatrice' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await admin('POST', `/api/suivi/${L.id}/records`, { kind: 'training', category: 'sst', title: 'Sauveteur secouriste du travail', date: '2025-03-12' });

  const row = (await admin('GET', '/api/entretiens')).data.rows.find((r) => r.employee_id === L.id && r.rule_id === 'pro');
  let r = await admin('POST', '/api/entretiens/preparations', { employee_id: L.id, rule_id: 'pro', seq: row.seq, planned: row.planned, message: 'Merci de préparer' });
  assert.equal(r.status, 201); assert.equal(r.data.kind, 'pro');
  const pid = r.data.id;
  assert.equal((await admin('POST', '/api/entretiens/preparations', { employee_id: L.id, rule_id: 'pro', seq: row.seq })).status, 400, 'pas deux préparations');

  // Le salarié prépare : réponses privées tant qu'il ne les transmet pas
  const mine = (await lea('GET', '/api/me/entretiens')).data;
  assert.equal(mine.length, 1); assert.equal(mine[0].questions[0].id, 'parcours');
  await lea('PUT', `/api/me/entretiens/${pid}`, { answers: { parcours: 'Tutorat des nouveaux formateurs', evolution: 'Coordination pédagogique' } });
  let d = (await admin('GET', `/api/entretiens/preparations/${pid}`)).data;
  assert.equal(d.shared, false); assert.equal(d.questions[0].answer, '', 'réponses privées avant transmission');
  await lea('PUT', `/api/me/entretiens/${pid}`, { answers: { parcours: 'Tutorat des nouveaux formateurs', evolution: 'Coordination pédagogique' }, share: true });
  assert.equal((await lea('PUT', `/api/me/entretiens/${pid}`, { answers: {} })).status, 400, 'plus modifiable');
  d = (await admin('GET', `/api/entretiens/preparations/${pid}`)).data;
  assert.equal(d.shared, true); assert.equal(d.status, 'partagee');
  assert.match(d.draft['Parcours depuis le dernier entretien'], /Tutorat/);
  assert.match(d.draft['Parcours depuis le dernier entretien'], /Sauveteur secouriste du travail/);
  assert.equal(d.draft['Souhaits d\'évolution'], 'Coordination pédagogique');
  assert.ok(d.phrases['Formations envisagées'].length);

  // Brouillon puis validation : PDF à signer, entretien professionnel enregistré
  await admin('PUT', `/api/entretiens/preparations/${pid}/compte-rendu`, { date: '2026-12-09', sections: { ...d.draft, 'Observations du salarié': 'RAS' } });
  assert.equal((await admin('GET', `/api/entretiens/preparations/${pid}`)).data.report['Observations du salarié'], 'RAS');
  assert.equal((await admin('POST', `/api/entretiens/preparations/${pid}/valider`, { date: '2099-01-01', sections: d.draft })).status, 400);
  r = await admin('POST', `/api/entretiens/preparations/${pid}/valider`, { date: '2026-12-09', sections: { ...d.draft, 'Observations du salarié': 'RAS' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const doc = (await lea('GET', '/api/documents')).data.find((x) => x.id === r.data.document_id);
  assert.equal(doc.action, 'sign'); assert.equal(doc.folder, 'Entretiens'); assert.match(doc.title, /entretien professionnel du 09\/12\/2026/);
  const next = (await admin('GET', '/api/entretiens')).data.rows.find((x) => x.employee_id === L.id && x.rule_id === 'pro');
  assert.equal(next.last_done, '2026-12-09', 'entretien professionnel marqué comme fait');
  assert.equal((await lea('GET', '/api/me/entretiens')).data[0].status, 'termine');
  assert.equal((await lea('GET', `/api/entretiens/preparations/${pid}`)).status, 403, 'réservé au service RH');
});
