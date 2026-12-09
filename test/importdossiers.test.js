'use strict';
process.env.ZOTRH_DATA_KEY = 'd4'.repeat(32);
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { PDFDocument, StandardFonts } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function pdf(lines) {
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const p = d.addPage();
  lines.forEach((l, i) => p.drawText(l, { x: 40, y: 780 - i * 16, size: 11, font: f }));
  return Buffer.from(await d.save());
}

test('import : un dossier « Eléments variables » n\'est pas une personne ; fausse fiche redistribuée puis supprimée', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dos-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, p, extra = '') => call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}${extra}`, buf, 'application/octet-stream');
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2024-01-08' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2024-01-08' })).data;
  const bog = (await call('POST', '/api/employees', { first_name: 'Eléments', last_name: 'VARIABLES', start_date: '2024-01-08' })).data;

  // Le dossier « Eléments variables » est ignoré : le dossier de la personne, plus haut, et le nom du fichier l'emportent
  let r = (await up(await pdf(['Avis d arret de travail']), 'DEMO/Archive/Léa TESTA/Bulletins de paie/Eléments variables/Léa TESTA - Certificat d_arrêt 04_04_25.pdf')).data;
  assert.equal(r.stored, true, r.reason); assert.equal(r.employee_id, A.id);
  // Un dossier de site (« DEMO SUD ») n'est pas proposé comme une personne
  r = (await up(await pdf(['Document']), 'DEMO/SALARIES/DEMO SUD/Bulletins/scan.pdf')).data;
  assert.equal(r.stored, false); assert.equal(r.person, undefined);

  // Dossier qui porte le nom de l'entreprise (« AB RECRUTEMENT DEMO ») : pas une personne ; rangé dans les documents de l'entreprise
  r = (await up(await pdf(['Fiche candidat']), 'DEMO/SALARIES/AB RECRUTEMENT DEMO/Annonce.pdf')).data;
  assert.equal(r.person, undefined);
  r = (await up(await pdf(['Fiche candidat 2']), 'DEMO/SALARIES/AB RECRUTEMENT DEMO/Annonce 2.pdf', `&company_folder=${encodeURIComponent('AB RECRUTEMENT DEMO')}`)).data;
  assert.equal(r.stored, true); assert.equal(r.company, true); assert.equal(r.visibility, 'admin');

  // Fausse fiche : documents déposés dessus par erreur, remis aux bons salariés puis fiche supprimée
  await up(await pdf(['Arret']), 'x/Paul EXEMPLO - Arrêt maladie 07_2024.pdf', `&employee_id=${bog.id}`);
  await up(await pdf(['Arret 2']), 'x/Arret Testa Léa 24 au 25-08.pdf', `&employee_id=${bog.id}`);
  // Titre sans nom : le nom écrit dans le document fait foi
  await up(await pdf(['Avis d arret de travail', 'Salarie : Paul EXEMPLO']), 'x/scan_0042.pdf', `&employee_id=${bog.id}`);
  const sus = (await call('GET', '/api/employees/fiches-suspectes')).data;
  assert.deepEqual(sus.map((x) => x.id), [bog.id]); assert.equal(sus[0].docs, 3);
  assert.equal((await call('POST', `/api/employees/${A.id}/redistribuer`)).status, 400);
  const red = (await call('POST', `/api/employees/${bog.id}/redistribuer`)).data;
  assert.equal(red.moved.length, 3); assert.equal(red.left.length, 0); assert.equal(red.deleted, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents WHERE employee_id = ?').get(B.id).n, 2);
  assert.equal((await call('GET', '/api/employees/fiches-suspectes')).data.length, 0);
});

test('import : nom écrit dans le document → rangé ; titre avec prénom seul → suggestion ; gérant lecture seule ↔ administrateur', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dos2-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, p, extra = '') => call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}${extra}`, buf, 'application/octet-stream');
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2024-01-08' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2024-01-08' })).data;
  await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Autre', start_date: '2024-01-08' });
  const bog = (await call('POST', '/api/employees', { first_name: 'Eléments', last_name: 'VARIABLES', start_date: '2024-01-08' })).data;

  // Ni le dossier ni le nom du fichier : le nom écrit dans le document (« TESTA Léa ») désigne la personne
  let r = (await up(await pdf(['Attestation employeur', 'Nom et prenom : TESTA Lea', 'Fait a Saint-Denis']), 'Scans/doc_0007.pdf')).data;
  assert.equal(r.stored, true, r.reason); assert.equal(r.employee_id, A.id); assert.match(r.method, /lu dans le document/);
  // Deux personnes nommées dans le texte : rien n'est deviné
  r = (await up(await pdf(['Planning', 'Lea TESTA et Paul EXEMPLO']), 'Scans/doc_0008.pdf')).data;
  assert.equal(r.stored, false);

  // Titre « Arrêt Exemplo » (nom seul) sur une fausse fiche : non déplacé d'office, mais proposé
  await up(await pdf(['Arret']), 'x/Arret Exemplo.pdf', `&employee_id=${bog.id}`);
  // Prénom porté par deux salariés : aucune suggestion
  await up(await pdf(['Arret du mois']), 'x/Arret Paul.pdf', `&employee_id=${bog.id}`);
  const sus = (await call('GET', '/api/employees/fiches-suspectes')).data[0];
  const d1 = sus.documents.find((d) => /Exemplo/.test(d.title)), d2 = sus.documents.find((d) => /Paul/.test(d.title));
  assert.equal(d1.suggest_id, B.id); assert.equal(d2.suggest_id, undefined);
  // Vieux document inutile : archivé dans les documents de l'entreprise (administrateurs seulement)
  assert.equal((await call('POST', `/api/documents/${d2.id}/archiver`)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents WHERE id = ?').get(d2.id).n, 0);
  assert.equal(db.prepare("SELECT folder FROM company_docs WHERE title = 'Arret Paul'").get().folder, 'Archives/Inutilisé');

  // Gérant : passage lecture seule → administrateur de la société → lecture seule, sans le retirer
  const inv = (await call('POST', '/api/group/access', { first_name: 'Gé', last_name: 'Rant', email: 'g@d.re', role: 'gerant', password: 'Gerant-essai-2026!' })).data;
  assert.equal(inv.ok, true);
  const gid = db.prepare("SELECT id FROM users WHERE email = 'g@d.re'").get().id;
  const coId = db.prepare("SELECT company_id FROM users WHERE email = 'a@d.re'").get().company_id;
  let acc = (await call('GET', '/api/group/access')).data;
  assert.deepEqual(acc.viewers.find((v) => v.user_id === gid).admin_of, []);
  assert.equal((await call('PUT', '/api/group/access/gerant', { user_id: gid, mode: 'admin', company_id: coId })).status, 200);
  acc = (await call('GET', '/api/group/access')).data;
  assert.deepEqual(acc.viewers.find((v) => v.user_id === gid).admin_of, [coId]);
  assert.equal(db.prepare('SELECT role FROM memberships WHERE user_id = ? AND company_id = ?').get(gid, coId).role, 'admin');
  assert.equal((await call('PUT', '/api/group/access/gerant', { user_id: gid, mode: 'lecture' })).status, 200);
  acc = (await call('GET', '/api/group/access')).data;
  const v = acc.viewers.find((x) => x.user_id === gid);
  assert.ok(v, 'toujours gérant'); assert.deepEqual(v.admin_of, []);
  assert.equal(db.prepare("SELECT role FROM users WHERE id = ?").get(gid).role, 'employee');
  // Ses propres droits : refusé
  const me = db.prepare("SELECT id FROM users WHERE email = 'a@d.re'").get().id;
  db.prepare('INSERT OR IGNORE INTO group_viewers (user_id, group_id) SELECT ?, group_id FROM companies WHERE id = ?').run(me, coId);
  assert.equal((await call('PUT', '/api/group/access/gerant', { user_id: me, mode: 'lecture' })).status, 400);
});

test('import : même prénom, autre nom → jamais rangé chez la mauvaise personne ; contrôle des rangements', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dos3-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, p, extra = '') => call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}${extra}`, buf, 'application/octet-stream');
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08' })).data;

  // Dossier « Lina EXEMPLO » alors que seule « Lina TESTA » a une fiche : pas rangé chez elle
  let r = (await up(await pdf(['Contrat']), 'Salaries/Lina EXEMPLO/Contrat.pdf')).data;
  assert.equal(r.stored, false); assert.notEqual(r.employee_id, A.id);
  // Dossier « Lina » seule : prénom unique, rien d'autre d'écrit → rangé
  r = (await up(await pdf(['Fiche']), 'Salaries/Lina/Fiche.pdf')).data;
  assert.equal(r.employee_id, A.id);

  // Document déjà mal rangé par une ancienne version : signalé, puis proposé à la bonne personne une fois sa fiche créée
  r = (await up(await pdf(['Arret ancien']), 'Salaries/Lina EXEMPLO/Arret.pdf', `&employee_id=${A.id}`)).data;
  assert.equal(r.stored, true);
  let dd = (await call('GET', '/api/documents/rangements-douteux')).data;
  assert.equal(dd.length, 1); assert.equal(dd[0].employee_id, A.id); assert.equal(dd[0].suggest_id, undefined);
  const B = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Exemplo', start_date: '2024-01-08' })).data;
  dd = (await call('GET', '/api/documents/rangements-douteux')).data;
  assert.equal(dd[0].suggest_id, B.id);
  assert.equal((await call('PUT', `/api/documents/${dd[0].id}/salarie`, { employee_id: B.id })).status, 200);
  assert.equal((await call('GET', '/api/documents/rangements-douteux')).data.length, 0);
  // « C'est bon » : n'est plus signalé
  r = (await up(await pdf(['Autre']), 'Salaries/Lina EXEMPLO/Autre.pdf', `&employee_id=${A.id}`)).data;
  const id = (await call('GET', '/api/documents/rangements-douteux')).data[0].id;
  await call('PUT', `/api/documents/${id}/rangement-ok`);
  assert.equal((await call('GET', '/api/documents/rangements-douteux')).data.length, 0);
});

test('import : arborescence de processus numérotée recréée dans les documents de l\'entreprise', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dos4-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, p) => call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}`, buf, 'application/octet-stream');
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  let r = (await up(await pdf(['Fiche de poste']), '07_Social/Fiche_de_poste_Assistant_v1.pdf')).data;
  assert.equal(r.stored, true, r.reason); assert.equal(r.company, true); assert.equal(r.folder, 'Processus de la structure/07 Social');
  r = (await up(await pdf(['Mails']), 'Procedures/03_Pedagogie/Suivi/Mails_Types_v6.pdf')).data;
  assert.equal(r.folder, 'Processus de la structure/03 Pedagogie/Suivi');
  // Hors arborescence numérotée : reconnu au nom
  r = (await up(await pdf(['Mails 2']), 'Divers/Bibliotheque_Mails_Types.pdf')).data;
  assert.equal(r.folder, 'Procédures et modèles/Modèles de mails et courriers');
});

test('import : fautes de frappe dans les noms tolérées ; rangement automatique de ce qui est sûr', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dos5-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, p, extra = '') => call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}${extra}`, buf, 'application/octet-stream');
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Rosaline', last_name: 'Bertoliano', start_date: '2024-01-08' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2024-01-08' })).data;
  // Lettres inversées dans le nom, une lettre changée dans le prénom : reconnue
  let r = (await up(await pdf(['Contrat']), 'Salaries/Rosaleine BERTOLIANO/Contrat.pdf')).data;
  assert.equal(r.employee_id, A.id, r.reason);
  r = (await up(await pdf(['Avenant']), 'Salaries/Rosaline BERTOILANO/Avenant.pdf')).data;
  assert.equal(r.employee_id, A.id, r.reason);
  // Trop d'écart : pas deviné
  r = (await up(await pdf(['Autre']), 'Salaries/Rosa BARTALINO/Autre.pdf')).data;
  assert.notEqual(r.employee_id, A.id);

  // Fausse fiche : le nom de famille seul (unique) suffit, rangé automatiquement à l'ouverture
  const bog = (await call('POST', '/api/employees', { first_name: 'Eléments', last_name: 'VARIABLES', start_date: '2024-01-08' })).data;
  await up(await pdf(['Arret x']), 'x/Arret EXEMPLO mars.pdf', `&employee_id=${bog.id}`);
  // Document chez la mauvaise personne, la bonne étant reconnue par nom et prénom
  await up(await pdf(['Fiche y']), 'Salaries/Paul EXEMPLO/Fiche.pdf', `&employee_id=${A.id}`);
  const auto = (await call('POST', '/api/rangement/auto')).data;
  assert.equal(auto.moved.length, 2);
  // Personne sans fiche nommée dans le dossier : fiche créée et ses documents rangés en un clic
  await up(await pdf(['Paie z']), 'Bulletins/Rosaline NOUVELLA/Paie.pdf', `&employee_id=${A.id}`);
  const dd = (await call('GET', '/api/documents/rangements-douteux')).data;
  assert.equal(dd.length, 1); assert.equal(dd[0].other_last, 'NOUVELLA'); assert.equal(dd[0].other_first, 'Rosaline');
  const nf = await call('POST', '/api/documents/creer-fiche-et-ranger', { first_name: dd[0].other_first, last_name: dd[0].other_last, statut: 'actuel', document_ids: [dd[0].id] });
  assert.equal(nf.status, 200, JSON.stringify(nf.data)); assert.equal(nf.data.moved, 1);
  assert.equal(db.prepare('SELECT last_name FROM employees WHERE id = ?').get(nf.data.employee_id).last_name, 'NOUVELLA');
  assert.equal((await call('GET', '/api/documents/rangements-douteux')).data.length, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents WHERE employee_id = ?').get(B.id).n, 2);
  // Sigles de documents (DPAE, RIB, CDD…) et prénoms supplémentaires : pas pris pour un nom de famille
  await up(await pdf(['Dpae w']), 'x/Rosaline DPAE.pdf', `&employee_id=${A.id}`);
  await up(await pdf(['Rib w']), 'x/Rosaline RIB.pdf', `&employee_id=${A.id}`);
  await up(await pdf(['Etat civil w']), 'x/Rosaline ZORBANE HELENE LYDIE.pdf', `&employee_id=${A.id}`);
  await up(await pdf(['Contrat w']), 'x/Rosaline CDD ZORBANE.pdf', `&employee_id=${A.id}`);
  await up(await pdf(['Attestation w']), 'x/Rosaline DEMO.pdf', `&employee_id=${A.id}`); // nom de l'entreprise : pas un nom de famille
  await up(await pdf(['Bulletin w']), 'x/Rosaline BEN Zorkal.pdf', `&employee_id=${A.id}`); // particule : « BEN ZORKAL »
  const d2 = (await call('GET', '/api/documents/rangements-douteux')).data;
  assert.equal(d2.length, 3, JSON.stringify(d2));
  assert.deepEqual([...new Set(d2.map((x) => `${x.other_first} ${x.other_last}`))].sort(), ['Rosaline BEN ZORKAL', 'Rosaline ZORBANE']);
});

test('import : dates de contrat lues dans les contrats, avenants et certificats ; correction à la main respectée', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dos6-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, p) => call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}`, buf, 'application/octet-stream');
  const emp = (id) => db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2026-12-10' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2025-02-01' })).data;
  const C = (await call('POST', '/api/employees', { first_name: 'Rosaline', last_name: 'Bertoliano', start_date: '2020-01-01' })).data;

  // CDD terminé, aucun bulletin après : date d'entrée corrigée, fin, et passage dans les anciens salariés
  let r = (await up(await pdf(['CONTRAT DE TRAVAIL A DUREE DETERMINEE', 'Nee le 12/03/1990', 'Le present contrat est conclu pour la periode du 01/09/2023 au 31/08/2024.', 'Fait le 28/08/2023']), 'Salaries/Lina TESTA/CDD Lina Testa.pdf')).data;
  assert.equal(r.employee_id, A.id, r.reason);
  let a = emp(A.id);
  assert.equal(a.start_date, '2023-09-01'); assert.equal(a.contract_type, 'CDD'); assert.equal(a.end_date, '2024-08-31');
  assert.equal(a.exit_date, '2024-08-31'); assert.equal(a.active, 0);

  // CDD renouvelé par avenant : fin repoussée, toujours en poste
  await up(await pdf(['CONTRAT DE TRAVAIL A DUREE DETERMINEE', 'Paul Exemplo est engage a compter du 01/02/2025 jusqu\'au 30/06/2025.']), 'Salaries/Paul EXEMPLO/Contrat CDD.pdf');
  await up(await pdf(['AVENANT N 1 AU CONTRAT DE TRAVAIL A DUREE DETERMINEE', 'Le contrat est renouvele et prendra fin le 31/03/2027.']), 'Salaries/Paul EXEMPLO/Avenant renouvellement.pdf');
  const b = emp(B.id);
  assert.equal(b.contract_type, 'CDD'); assert.equal(b.end_date, '2027-03-31'); assert.equal(b.active, 1); assert.equal(b.exit_date, null);

  // Date corrigée à la main : un contrat déjà ancien ne la remplace plus ; le certificat de travail donne la sortie
  const cur = (await call('GET', `/api/employees/${C.id}`)).data;
  await call('PUT', `/api/employees/${C.id}`, { ...cur, start_date: '2019-05-06' });
  db.prepare("UPDATE employees SET dates_manual_at = datetime('now', '-1 hour') WHERE id = ?").run(C.id);
  await up(await pdf(['CONTRAT DE TRAVAIL A DUREE INDETERMINEE', 'Rosaline Bertoliano est engagee a compter du 01/06/2019.']), 'Salaries/Rosaline BERTOLIANO/CDI.pdf');
  assert.equal(emp(C.id).start_date, '2019-05-06');
  await up(await pdf(['CERTIFICAT DE TRAVAIL', 'Je soussigne certifie avoir employe Rosaline Bertoliano du 06/05/2019 au 15/10/2026.']), 'Salaries/Rosaline BERTOLIANO/Certificat de travail.pdf');
  const c = emp(C.id);
  assert.equal(c.start_date, '2019-05-06'); assert.equal(c.exit_date, '2026-10-15'); assert.equal(c.active, 0);

  // Relecture des documents déjà importés : rien à refaire
  assert.equal((await call('POST', '/api/contrats/lire-dates')).data.filled.length, 0);
});

test('RIB : IBAN gardé et confirmé seulement s\'il est au nom du salarié ; informations demandées au salarié ; justificatif envoyé', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dos7-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; }; };
  const call = client(), sal = client();
  const up = (buf, p) => call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}`, buf, 'application/octet-stream');
  const emp = (id) => db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2024-01-08' })).data;
  // RIB au nom du salarié : IBAN enregistré et confirmé, sans rien demander
  await up(await pdf(['RELEVE D IDENTITE BANCAIRE', 'Titulaire : MME TESTA LINA', 'IBAN FR76 3000 6000 0112 3456 7890 189']), 'Salaries/Lina TESTA/RIB.pdf');
  assert.ok(emp(A.id).iban_enc); assert.ok(emp(A.id).iban_checked_at);
  // RIB au nom de quelqu'un d'autre, rangé chez Paul : ignoré
  await up(await pdf(['RELEVE D IDENTITE BANCAIRE', 'Titulaire : M AUTRE PERSONNE', 'IBAN FR76 3000 6000 0112 3456 7890 189']), 'Salaries/Paul EXEMPLO/RIB Paul.pdf');
  assert.equal(emp(B.id).iban_enc, null);
  // Le bulletin électronique (en attente du salarié) ne compte pas dans le total de l'administrateur
  let todo = (await call('GET', '/api/employees/a-completer')).data;
  const pb = todo.employees.find((e) => e.employee_id === B.id);
  assert.ok(pb.items.some((i) => i.field === 'ebulletin'));
  assert.equal(todo.total, todo.employees.reduce((n, e) => n + e.items.filter((i) => !['employee', 'asked'].includes(i.reason)).length, 0));
  const med = pb.items.find((i) => i.field === 'medical'); assert.ok(med.askable);
  // Demande au salarié : visible dans son espace, puis justificatif envoyé
  assert.equal((await call('POST', '/api/employees/demander', { items: [{ employee_id: B.id, field: 'medical' }, { employee_id: B.id, field: 'inconnu' }] })).data.asked, 1);
  todo = (await call('GET', '/api/employees/a-completer')).data;
  assert.equal(todo.employees.find((e) => e.employee_id === B.id).items.find((i) => i.field === 'medical').reason, 'asked');
  await call('POST', `/api/employees/${B.id}/account`, { email: 'paul@d.re', password: 'Zt-essai-2026!', role: 'employee' });
  await sal('POST', '/api/login', { email: 'paul@d.re', password: 'Zt-essai-2026!' });
  const mine = (await sal('GET', '/api/me/a-completer')).data.items;
  assert.ok(mine.some((i) => i.key === 'medical' && i.upload === 'medecine'));
  assert.ok(mine.some((i) => i.key === 'iban'));
  assert.equal((await sal('POST', '/api/me/justificatif?type=medecine', Buffer.from('MZ'), 'application/pdf')).status, 400);
  const sent = await sal('POST', '/api/me/justificatif?type=medecine', await pdf(['ATTESTATION DE SUIVI INDIVIDUEL DE L ETAT DE SANTE', 'Visite du 12/03/2024']), 'application/pdf');
  assert.equal(sent.status, 201, JSON.stringify(sent.data));
  assert.equal(emp(B.id).medical_visit_date, '2024-03-12');
  assert.ok(!(await sal('GET', '/api/me/a-completer')).data.items.some((i) => i.key === 'medical'));
  // Un salarié ne peut pas demander pour les autres
  assert.equal((await sal('POST', '/api/employees/demander', { items: [] })).status, 403);
  // IBAN non confirmé (saisi sans RIB à son nom) : effacé, RIB supprimé, demandé au salarié
  db.prepare("UPDATE employees SET iban_enc = (SELECT iban_enc FROM employees WHERE id = ?), iban_checked_at = NULL WHERE id = ?").run(A.id, B.id);
  const ribB = db.prepare("SELECT COUNT(*) AS n FROM documents WHERE employee_id = ? AND kind = 'rib'").get(B.id).n;
  assert.equal(ribB, 1);
  const x = (await call('POST', '/api/banque/iban-a-demander')).data;
  assert.equal(x.cleared, 1); assert.equal(x.removed, 1);
  assert.equal(emp(B.id).iban_enc, null);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM documents WHERE employee_id = ? AND kind = 'rib'").get(B.id).n, 0);
  assert.ok(emp(A.id).iban_enc, 'IBAN confirmé : intact');
  // Mutuelle : dispense notée, la lettre de refus sert de justificatif
  db.prepare("UPDATE employees SET mutuelle = 'dispense', mutuelle_proof = 0 WHERE id = ?").run(A.id);
  await up(await pdf(['Je soussignee Lina Testa refuse d adherer au contrat collectif', 'Fait le 10/01/2024']), 'Salaries/Lina TESTA/Lettre de refus mutuelle.pdf');
  assert.equal(emp(A.id).mutuelle_proof, 1);
  // Départ enregistré à l'avance : une fois la date passée, plus dans l'effectif
  const fut = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  await call('POST', `/api/suivi/${A.id}/depart`, { exit_date: fut, exit_reason: 'Démission' });
  assert.equal(emp(A.id).active, 1);
  db.prepare("UPDATE employees SET exit_date = '2025-01-31' WHERE id = ?").run(A.id);
  await call('POST', '/api/contrats/lire-dates');
  assert.equal(emp(A.id).active, 0);
});

test('documents personnels jamais visibles de tous ; brut et net repris des bulletins', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dos8-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, p) => call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}`, buf, 'application/octet-stream');
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08', contract_type: 'CDI' })).data;
  const slip = (name) => pdf(['BULLETIN DE PAIE', 'Periode du 01/10/2026 au 31/10/2026', name, 'Convention collective nationale des organismes de formation',
    'Salaire de base 151,67 11,8800 1 801,84', 'Total cotisations 389,49', 'NET A PAYER AVANT IMPOT 1 412,35']);
  // Nom collé « LTESTA » (initiale + nom) et texte qui cite la convention collective : coffre-fort du salarié
  const r1 = (await up(await slip('Mme Lina TESTA'), 'Import/bulletin-LTESTA.pdf')).data;
  assert.ok(!r1.company, JSON.stringify(r1));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM documents WHERE employee_id = ? AND kind = 'bulletin'").get(A.id).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM company_docs').get().n, 0);
  // Déposé à la main dans un dossier visible de tous : remis dans le coffre-fort
  const r2 = await call('POST', `/api/docs-entreprise?folder=${encodeURIComponent('Obligations légales/Convention collective et accords')}&name=bp-novembre.pdf`,
    await pdf(['BULLETIN DE PAIE', 'Periode du 01/11/2026 au 30/11/2026', 'Mme Lina TESTA', 'Salaire de base 151,67 11,8800 1 801,84', 'NET A PAYER AVANT IMPOT 1 412,35']), 'application/pdf');
  assert.equal(r2.status, 201);
  assert.equal(r2.data.personal?.employee_id, A.id, JSON.stringify(r2.data));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM company_docs').get().n, 0);
  // Document personnel sans salarié identifiable : mis en lieu confidentiel ; vrai document de l'entreprise : laissé
  db.prepare("INSERT INTO company_docs (company_id, folder, title, ext, storage_key, size_bytes, sha256) VALUES (1, 'Vie de l''entreprise/Livret d''accueil', 'Livret accueil 2026', 'pdf', 'x', 1, 'y')").run();
  await call('POST', `/api/docs-entreprise?folder=${encodeURIComponent('Vie de l\'entreprise/Livret d\'accueil')}&name=RIB inconnu.pdf`, await pdf(['Releve d identite bancaire', 'Titulaire : M PERSONNE INCONNUE']), 'application/pdf');
  const left = db.prepare('SELECT title, folder FROM company_docs ORDER BY id').all();
  assert.deepEqual(left.map((d) => d.folder), ["Vie de l'entreprise/Livret d'accueil", 'Direction (confidentiel)']);
  assert.ok(Array.isArray((await call('POST', '/api/docs-entreprise/verifier-personnels')).data.moved));
  // Brut et net repris du dernier bulletin
  const pr = (await call('POST', '/api/salaires/depuis-bulletins')).data;
  const e = db.prepare('SELECT base_salary_cents, pay_ref FROM employees WHERE id = ?').get(A.id);
  assert.equal(e.base_salary_cents, 180184, JSON.stringify(pr));
  assert.equal(JSON.parse(e.pay_ref).net_cents, 141235);
  const rem = (await call('GET', '/api/remunerations')).data;
  const mine = (rem.employees || rem).find?.((x) => x.employee_id === A.id || x.id === A.id);
  if (mine) assert.equal(mine.doc?.net, 1412.35);
});
