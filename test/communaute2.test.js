'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { splitRcc } = require('../src/lib/timepolicy');

test('annonces des salariés, participation aux événements, photo, agenda, coffre-fort en dossiers, organigramme', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-vault-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { vaultDir: vault }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, h = {}) => {
    const raw = Buffer.isBuffer(b);
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie, ...h }, body: b === undefined ? undefined : raw ? b : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const type = r.headers.get('content-type') || '';
    return { status: r.status, data: type.includes('json') ? await r.json() : await r.text(), type };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Camille', lastName: 'Admin', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06' })).data;
  const K = (await admin('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2025-01-06' })).data;
  const tok = new URL((await admin('POST', `/api/employees/${L.id}/invite`, { email: 'lea@d.re' })).data.url).searchParams.get('invitation');
  await lea('POST', `/api/invitations/${tok}`, { password: 'mon-mot-de-passe' });

  // Annonce d'un salarié : en attente de validation (réglage par défaut), invisible des autres
  const p = (await lea('POST', '/api/posts', { kind: 'evenement', title: 'Pot de départ', body: 'Venez nombreux', event_at: '2026-12-18T17:30', location: 'Salle 2', pinned: true, ack_required: true })).data;
  assert.equal(p.status, 'pending');
  assert.equal(p.pinned, 0); assert.equal(p.ack_required, 0);
  assert.equal((await lea('POST', '/api/posts', { kind: 'petite_annonce', title: 'Vends vélo', body: 'Bon état' })).data.status, 'pending', 'tous les types pour les salariés');
  assert.equal((await lea('POST', '/api/posts', { kind: 'inconnu', title: 'x', body: 'y' })).status, 400);
  assert.ok((await admin('GET', '/api/alerts')).data.some((a) => /à valider/.test(a.title)));
  assert.equal((await lea('POST', `/api/posts/${p.id}/rsvp`, { answer: 'yes' })).status, 400, 'pas de réponse avant publication');
  assert.equal((await lea('POST', `/api/posts/${p.id}/approve`)).status, 403);
  await admin('POST', `/api/posts/${p.id}/approve`);
  // Participation et fichier agenda
  await lea('POST', `/api/posts/${p.id}/rsvp`, { answer: 'yes' });
  await admin('POST', `/api/posts/${p.id}/rsvp`, { answer: 'no' });
  const seen = (await lea('GET', '/api/posts')).data.find((x) => x.id === p.id);
  assert.deepEqual(seen.rsvp, { mine: 'yes', yes: ['Léa Hoarau'], no: 1 });
  const ics = await lea('GET', `/api/posts/${p.id}/event.ics`);
  assert.match(ics.type, /text\/calendar/);
  assert.match(ics.data, /DTSTART:20261218T133000Z/); // 17 h 30 à La Réunion = 13 h 30 UTC
  assert.match(ics.data, /SUMMARY:Pot de départ/);
  // Annonces désactivées par l'administrateur
  assert.equal((await lea('PUT', '/api/posts/settings', { posts_policy: 'off' })).status, 403);
  await admin('PUT', '/api/posts/settings', { posts_policy: 'off' });
  assert.equal((await lea('POST', '/api/posts', { kind: 'info', title: 'a', body: 'b' })).status, 403);
  await admin('PUT', '/api/posts/settings', { posts_policy: 'free' });
  assert.equal((await lea('POST', '/api/posts', { kind: 'info', title: 'Covoiturage', body: 'Départ Saint-Paul' })).data.status, 'published');

  // Photo de profil : la sienne seulement, image vérifiée
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);
  assert.equal((await lea('PUT', '/api/me/photo', Buffer.from('pas une image'), { 'Content-Type': 'image/jpeg' })).status, 400);
  assert.equal((await lea('PUT', '/api/me/photo', jpg, { 'Content-Type': 'image/jpeg' })).status, 200);
  assert.deepEqual((await admin('GET', '/api/photos')).data.map((x) => x.employee_id), [L.id]);
  assert.equal((await admin('GET', `/api/photos/${L.id}`)).status, 200);
  assert.equal((await lea('DELETE', `/api/employees/${L.id}/photo`)).status, 403);
  await admin('DELETE', `/api/employees/${L.id}/photo`);
  assert.equal((await admin('GET', '/api/photos')).data.length, 0);

  // Agenda d'équipe : absence de Kévin visible de Léa, sans motif
  const lv = db.prepare(`INSERT INTO leave_requests (company_id, employee_id, type, start_date, end_date, days, status) VALUES (?,?,?,?,?,?,?)`);
  lv.run(1, K.id, 'MALADIE', '2026-11-03', '2026-11-09', 6, 'approved');
  const cal = (await lea('GET', '/api/team-calendar?from=2026-10-26&to=2026-12-06')).data;
  const abs = cal.absences.find((a) => a.employee_id === K.id);
  assert.ok(abs && !('type' in abs), 'le motif reste caché aux collègues');
  assert.equal((await admin('GET', '/api/team-calendar?from=2026-10-26&to=2026-12-06')).data.absences.find((a) => a.employee_id === K.id).type, 'MALADIE');
  assert.ok(cal.holidays.some((h) => h.date === '2026-11-11'));

  // Coffre-fort : dossiers et sous-dossiers
  await admin('POST', '/api/vault/folders', { path: 'Formation/Attestations' });
  assert.deepEqual((await admin('GET', '/api/vault/folders')).data, ['Formation', 'Formation/Attestations']);
  const pdf = Buffer.from('%PDF-1.4\n%fictif\n');
  await admin('POST', `/api/documents/upload?employee_id=${L.id}&kind=formation&title=SST&folder=${encodeURIComponent('Formation/Attestations')}`, pdf, { 'Content-Type': 'application/pdf' });
  const docs = (await lea('GET', '/api/documents')).data;
  assert.equal(docs[0].folder, 'Formation/Attestations');
  assert.equal((await lea('GET', `/api/documents/${docs[0].id}/file`)).status, 200, 'le salarié télécharge son document');
  assert.equal((await admin('DELETE', '/api/vault/folders', { path: 'Formation' })).status, 400, 'dossier non vide');
  await admin('PUT', `/api/documents/${docs[0].id}/folder`, { folder: '' });
  assert.equal((await admin('DELETE', '/api/vault/folders', { path: 'Formation' })).status, 200);

  // Organigramme : déplacement, boucle refusée, import d'un tableau
  await admin('PUT', `/api/orgchart/${K.id}`, { manager_id: L.id });
  assert.equal((await admin('PUT', `/api/orgchart/${L.id}`, { manager_id: K.id })).status, 400, 'boucle refusée');
  assert.equal((await lea('PUT', `/api/orgchart/${K.id}`, { manager_id: null })).status, 403);
  const csv = Buffer.from('﻿Nom;Prénom;Poste;Service;Responsable\nPayet;Kévin;Commercial;Ventes;Camille Admin\nHoarau;Léa;Chargée RH;RH;Camille Admin\nInconnu;Zoé;;;\n');
  const rep = (await admin('POST', '/api/orgchart/import', csv, { 'Content-Type': 'text/csv' })).data;
  assert.equal(rep.updated, 2);
  assert.deepEqual(rep.not_found, ['Zoé Inconnu']);
  const org = (await lea('GET', '/api/orgchart')).data;
  const boss = org.find((n) => n.last_name === 'Admin');
  assert.equal(org.find((n) => n.id === K.id).manager_id, boss.id);
  assert.equal(org.find((n) => n.id === K.id).job_title, 'Commercial');
});

test('repos compensateur : repos majoré (règle légale) ou heure pour heure avec majoration payée', () => {
  const weeks = [{ week: '2026-11-02', weekEnd: '2026-11-08', overtime25: 4, overtime50: 0 }];
  assert.equal(splitRcc(weeks, null).get('2026-11-02').rcc_minutes, 300); // 4 h à 25 % = 5 h
  const simple = splitRcc(weeks, null, 'simple').get('2026-11-02');
  assert.equal(simple.rcc_minutes, 240);
  assert.equal(simple.maj_hours, 1); // 4 h × 25 % = 1 h payée au taux normal
});
