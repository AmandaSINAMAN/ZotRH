'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test("inscription libre d'un salarié avec son identifiant personnel, validée par l'administrateur", async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const mk = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const adm = mk(), pub = mk();
  await adm('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'Rose', lastName: 'Admin', email: 'rh@d.re', password: 'Zt-essai-2026!', profile: 'rh' });
  const fiche = (await adm('POST', '/api/employees', { first_name: 'Léa', last_name: 'HOARAU', start_date: '2024-01-08' })).data;

  // Sans lien, rien n'est possible
  assert.equal((await pub('GET', '/api/inscription/faux')).status, 404);
  const link = (await adm('POST', '/api/inscription-lien', { action: 'create' })).data;
  const tok = new URL(link.url).searchParams.get('inscription');
  assert.equal((await pub('GET', `/api/inscription/${tok}`)).data.company, 'CFA Démo');

  const demande = { first_name: 'Lea', last_name: 'Hoarau', birth_date: '1995-04-02', email: 'Lea.perso@exemple.re', phone: '0692 11 22 33', address: '1 rue des Lilas', postal_code: '97400', city: 'Saint-Denis', emergency_name: 'Paul HOARAU', emergency_phone: '0692 44 55 66', password: 'unmotdepasse!', password2: 'x', rgpd: true };
  assert.equal((await pub('POST', `/api/inscription/${tok}`, { ...demande, rgpd: false })).status, 400, 'case RGPD obligatoire');
  assert.equal((await pub('POST', `/api/inscription/${tok}`, demande)).status, 201);
  assert.equal((await pub('POST', `/api/inscription/${tok}`, demande)).status, 400, 'demande déjà en attente');

  // Connexion impossible avant validation, avec un message clair
  const early = await pub('POST', '/api/login', { email: 'lea.perso@exemple.re', password: 'unmotdepasse!' });
  assert.equal(early.status, 401); assert.match(early.data.error, /attente/);

  const reqs = (await adm('GET', '/api/inscriptions')).data;
  assert.equal(reqs.length, 1); assert.equal(reqs[0].suggestion, fiche.id, 'fiche retrouvée par le nom');
  assert.equal((await adm('GET', '/api/inscription-lien')).data.pending, 1);
  const ok = await adm('POST', `/api/inscriptions/${reqs[0].id}/valider`, { employee_id: fiche.id });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));

  // Connexion avec l'e-mail personnel, coordonnées visibles par le salarié et le RH
  assert.equal((await pub('POST', '/api/login', { email: 'lea.perso@exemple.re', password: 'unmotdepasse!' })).status, 200);
  const me = (await pub('GET', '/api/me')).data;
  assert.equal(me.employee.id, fiche.id); assert.equal(me.employee.perso_enc, undefined, 'jamais le chiffré');
  const p = (await pub('GET', '/api/me/perso')).data;
  assert.equal(p.city, 'Saint-Denis'); assert.equal(p.emergency_name, 'Paul HOARAU');
  assert.equal((await pub('PUT', '/api/me/perso', { city: 'Saint-Paul', postal_code: '974' })).status, 400, 'code postal invalide');
  assert.equal((await pub('PUT', '/api/me/perso', { city: 'Saint-Paul', postal_code: '97460' })).status, 200);
  assert.equal((await adm('GET', `/api/employees/${fiche.id}/perso`)).data.city, 'Saint-Paul');
  assert.equal((await adm('GET', '/api/employees-perso')).data[fiche.id].phone, '0692 11 22 33');
  assert.equal((await pub('GET', '/api/employees-perso')).status, 403, 'réservé au RH');
  assert.equal((await pub('GET', `/api/employees/${fiche.id}/perso`)).status, 403);

  // Nouvelle personne sans fiche : création de la fiche à la validation ; refus possible
  await pub('POST', '/api/logout');
  await pub('POST', `/api/inscription/${tok}`, { ...demande, first_name: 'Noé', last_name: 'Payet', email: 'noe@exemple.re' });
  await pub('POST', `/api/inscription/${tok}`, { ...demande, first_name: 'Inconnu', last_name: 'X', email: 'x@exemple.re' });
  const list = (await adm('GET', '/api/inscriptions')).data.filter((r) => r.status === 'pending');
  const noe = list.find((r) => r.first_name === 'Noé'), x = list.find((r) => r.first_name === 'Inconnu');
  assert.equal(noe.suggestion, null);
  assert.equal((await adm('POST', `/api/inscriptions/${noe.id}/valider`, {})).status, 400, "date d'entrée obligatoire");
  const created = await adm('POST', `/api/inscriptions/${noe.id}/valider`, { start_date: '2026-12-01' });
  assert.equal(created.status, 200);
  assert.ok((await adm('GET', '/api/employees')).data.some((e) => e.id === created.data.employee_id && e.last_name === 'PAYET'));
  assert.equal((await adm('POST', `/api/inscriptions/${x.id}/refuser`, { reason: 'inconnu' })).status, 200);
  assert.equal((await pub('POST', '/api/login', { email: 'x@exemple.re', password: 'unmotdepasse!' })).status, 401);

  // Lien changé : l'ancien ne marche plus
  await adm('POST', '/api/inscription-lien', { action: 'create' });
  assert.equal((await pub('GET', `/api/inscription/${tok}`)).status, 404);
});

test('prénom et nom inversés : repérage, proposition et correction ; ancien contact personnel réparti', async (t) => {
  const N = require('../src/lib/noms');
  assert.deepEqual(N.splitFull('LEBON EMILE'), { last_name: 'LEBON', first_name: 'Emile' });
  assert.deepEqual(N.splitFull('EMILE LEBON'), { first_name: 'Emile', last_name: 'LEBON' });
  assert.deepEqual(N.splitFull('Léa HOARAU'), { first_name: 'Léa', last_name: 'HOARAU' });
  const db = openDb(':memory:');
  let server = createApp(db, { noTimers: true }).listen(0);
  const base = () => `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base() + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'Rose', lastName: 'Admin', email: 'rh@d.re', password: 'Zt-essai-2026!', profile: 'rh' });
  const a = (await call('POST', '/api/employees', { first_name: 'LEBON', last_name: 'EMILE', start_date: '2024-01-08' })).data;
  const b = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'HOARAU', start_date: '2024-01-08' })).data;
  db.prepare("UPDATE employees SET personal_contact = 'perso : 0692 12 34 56 / lea.h@gmail.com' WHERE id = ?").run(b.id);
  const list = (await call('GET', '/api/employees/noms-a-verifier')).data;
  assert.equal(list.length, 1); assert.equal(list[0].suggested, 'swap'); assert.deepEqual(list[0].swap, { first_name: 'Emile', last_name: 'LEBON' });
  assert.equal((await call('POST', '/api/employees/noms', { rows: [{ id: a.id, ...list[0].swap }] })).data.updated, 1);
  const e = (await call('GET', '/api/employees')).data.find((x) => x.id === a.id);
  assert.equal(e.first_name, 'Emile'); assert.equal(e.last_name, 'LEBON');
  assert.equal((await call('GET', '/api/employees/noms-a-verifier')).data.length, 0);
  // Redémarrage : l'ancienne note est répartie en téléphone et e-mail personnels
  server.close(); server = createApp(db, { noTimers: true }).listen(0); t.after(() => server.close());
  await new Promise((r) => server.once('listening', r).address?.() && r());
  const p = (await call('GET', `/api/employees/${b.id}/perso`)).data;
  assert.equal(p.phone, '0692 12 34 56'); assert.equal(p.email, 'lea.h@gmail.com'); assert.equal(p.note, '');
});

test("invitation : envoi par e-mail d'un lien déjà créé (lien vérifié, e-mails requis)", async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'Rose', lastName: 'Admin', email: 'rh@d.re', password: 'Zt-essai-2026!', profile: 'rh' });
  const e = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'HOARAU', start_date: '2024-01-08' })).data;
  const inv = (await call('POST', `/api/employees/${e.id}/invite`, {})).data;
  const bad = await call('POST', `/api/employees/${e.id}/invite/email`, { email: 'lea@exemple.re', url: 'https://x/?invitation=faux' });
  assert.equal(bad.status, 400); assert.match(bad.data.error, /expiré/);
  const off = await call('POST', `/api/employees/${e.id}/invite/email`, { email: 'lea@exemple.re', url: inv.url });
  assert.equal(off.status, 400); assert.match(off.data.error, /activés/);
});

test('coffre-fort : renommer un document (nom téléchargé, type, mois)', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, raw) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', Cookie: cookie }, body: raw || (b === undefined ? undefined : JSON.stringify(b)) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, headers: r.headers, data: r.headers.get('content-type')?.includes('json') ? await r.json() : null }; };
  await call('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'Rose', lastName: 'Admin', email: 'rh@d.re', password: 'Zt-essai-2026!', profile: 'rh' });
  const e = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'HOARAU', start_date: '2024-01-08' })).data;
  const up = await call('POST', `/api/import/fichier?filename=${encodeURIComponent('scan 0042.pdf')}&employee_id=${e.id}&kind=bulletin`, null, Buffer.from('%PDF-1.4\n%x\n'));
  const id = up.data.document_id;
  assert.equal((await call('PUT', `/api/documents/${id}/titre`, { title: 'Bulletin juin', kind: 'bulletin', period: '' })).status, 400, 'mois obligatoire pour un bulletin');
  const ok = await call('PUT', `/api/documents/${id}/titre`, { title: 'Bulletin de paie juin 2026 - Léa HOARAU', kind: 'bulletin', period: '2026-06' });
  assert.equal(ok.status, 200);
  const f = await call('GET', `/api/documents/${id}/file`);
  assert.match(decodeURIComponent(f.headers.get('content-disposition')), /Bulletin de paie juin 2026 - Léa HOARAU\.pdf/);
});

test("import : bulletins renommés « Paie mois année » d'après le nom du fichier", async (t) => {
  const { periodInName, periodInText } = require('../src/routes/importer');
  assert.equal(periodInName('Juillet 2026 - Quentin HIVANHOE'), '2026-07');
  assert.equal(periodInName('Bulletin de paie - 04 - avril 2026 - Quentin'), '2026-04');
  assert.equal(periodInText('Entrée le 01/09/2020 Période du 01/04/2026 au 30/04/2026'), '2026-04');
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, raw) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': raw ? 'application/octet-stream' : 'application/json', Cookie: cookie }, body: raw || (b === undefined ? undefined : JSON.stringify(b)) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'CFA Démo', siret: '12345678900011', firstName: 'Rose', lastName: 'Admin', email: 'rh@d.re', password: 'Zt-essai-2026!', profile: 'rh' });
  await call('POST', '/api/employees', { first_name: 'Quentin', last_name: 'HIVANOHE', start_date: '2026-01-05' });
  const r = await call('POST', `/api/import/fichier?filename=${encodeURIComponent('Juillet 2026 - Quentin HIVANHOE.pdf')}&path=${encodeURIComponent('STAGES/Quentin HIVANOHE/Bulletin de paie/Juillet 2026 - Quentin HIVANHOE.pdf')}`, null, Buffer.from('%PDF-1.4\n%x\n'));
  assert.equal(r.data.stored, true, JSON.stringify(r.data)); assert.equal(r.data.kind, 'bulletin'); assert.equal(r.data.folder, null);
  const d = db.prepare('SELECT title, period, original_name FROM documents WHERE id = ?').get(r.data.document_id);
  assert.deepEqual({ ...d }, { title: 'Paie juillet 2026', period: '2026-07', original_name: 'Juillet 2026 - Quentin HIVANHOE.pdf' });
  assert.equal((await call('POST', '/api/import/bulletins/renommer')).data.renamed, 0, 'déjà renommé');
});
