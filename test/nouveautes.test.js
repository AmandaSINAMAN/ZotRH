'use strict';
process.env.ZOTRH_DATA_KEY = '6'.repeat(64);
process.env.ZOTRH_VAULT = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'zotrh-nouv-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

function setup(t) {
  const server = createApp(openDb(':memory:')).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (m, u, b, raw) => {
      const headers = { Cookie: cookie };
      headers['Content-Type'] = raw ? 'application/pdf' : 'application/json';
      const r = await fetch(base + u, { method: m, headers, body: raw || (b === undefined ? undefined : JSON.stringify(b)) });
      const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      return r;
    };
  };
  return client;
}

test('modèle de bulletin : choix, couleur, options et aperçu fictif', async (t) => {
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  let r = await (await a('GET', '/api/paie/bulletin-style')).json();
  assert.equal(r.style.model, 'classique');
  assert.ok(r.models.moderne && r.models.compact && r.models.sobre);
  assert.equal((await a('PUT', '/api/paie/bulletin-style', { model: 'inconnu' })).status, 400);
  assert.equal((await a('PUT', '/api/paie/bulletin-style', { color: 'red' })).status, 400);
  r = await (await a('PUT', '/api/paie/bulletin-style', { model: 'moderne', color: '#1f5f8b', show_cost: false })).json();
  assert.equal(r.style.model, 'moderne'); assert.equal(r.style.show_cost, false); assert.equal(r.style.show_leave, true);
  for (const m of ['classique', 'moderne', 'sobre', 'compact']) {
    const p = await a('GET', `/api/paie/bulletin-apercu?model=${m}&color=%232b7a4b&show_engine=0`);
    assert.equal(p.status, 200);
    assert.equal(Buffer.from(await p.arrayBuffer()).subarray(0, 4).toString(), '%PDF');
  }
});

test('modèles d\'entretien de l\'entreprise : dépôt, visibilité salariés, formats refusés', async (t) => {
  const client = setup(t); const a = client(), s = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const e = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  await a('POST', `/api/employees/${e.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!', role: 'employee' });
  const pdf = Buffer.from('%PDF-1.4\n% modèle fictif\n%%EOF\n');
  assert.equal((await a('POST', '/api/entretiens/modeles?name=x.exe', null, Buffer.from('MZ....'))).status, 400);
  assert.equal((await a('POST', '/api/entretiens/modeles?name=faux.pdf', null, Buffer.from('pas un pdf'))).status, 400);
  let r = await a('POST', '/api/entretiens/modeles?name=Entretien%20annuel.pdf&shared=1', null, pdf);
  assert.equal(r.status, 201);
  const pub = await r.json(); assert.equal(pub.title, 'Entretien annuel');
  r = await a('POST', '/api/entretiens/modeles?name=grille.pdf&title=Grille%20manager&shared=0', null, pdf);
  const priv = await r.json();
  assert.equal((await (await a('GET', '/api/entretiens/modeles')).json()).length, 2);
  await s('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  const seen = await (await s('GET', '/api/entretiens/modeles')).json();
  assert.deepEqual(seen.map((x) => x.id), [pub.id], 'le salarié ne voit que les modèles partagés');
  assert.equal((await s('GET', `/api/entretiens/modeles/${priv.id}/file`)).status, 404);
  const f = await s('GET', `/api/entretiens/modeles/${pub.id}/file`);
  assert.equal(f.status, 200); assert.ok(Buffer.from(await f.arrayBuffer()).equals(pdf));
  assert.equal((await s('POST', '/api/entretiens/modeles?name=a.pdf', null, pdf)).status, 403);
  await a('PUT', `/api/entretiens/modeles/${priv.id}`, { shared: true });
  assert.equal((await (await s('GET', '/api/entretiens/modeles')).json()).length, 2);
  assert.equal((await a('DELETE', `/api/entretiens/modeles/${priv.id}`)).status, 200);
  assert.equal((await (await a('GET', '/api/entretiens/modeles')).json()).length, 1);
});

test('gérant qui gère aussi : vue groupe et droits d\'administrateur', async (t) => {
  const client = setup(t); const a = client(), g = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const me = await (await a('GET', '/api/me')).json();
  const r = await a('POST', '/api/group/access', { email: 'gerant@d.re', password: 'motdepasse-g', role: 'gerant_admin', company_id: me.company.id });
  assert.equal(r.status, 201, await r.clone().text());
  await g('POST', '/api/login', { email: 'gerant@d.re', password: 'motdepasse-g' });
  const gm = await (await g('GET', '/api/me')).json();
  assert.equal(gm.user.role, 'admin');
  assert.equal((await g('GET', '/api/employees')).status, 200, 'il gère les salariés');
  assert.equal((await g('GET', '/api/group/overview')).status, 200, 'il garde la vue de pilotage');
});

test('documents de l\'entreprise : accès par dossier, et document « réservé RH » invisible du salarié', async (t) => {
  const client = setup(t); const a = client(), s = client(), m = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const e = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  const mgr = await (await a('POST', '/api/employees', { first_name: 'Paul', last_name: 'Grondin', start_date: '2020-01-06' })).json();
  await a('POST', `/api/employees/${e.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!', role: 'employee' });
  await a('POST', `/api/employees/${mgr.id}/account`, { email: 'paul@d.re', password: 'Zt-essai-2026!', role: 'manager' });
  const pdf = Buffer.from('%PDF-1.4\n% document fictif\n%%EOF\n');
  const up = async (folder, name) => (await a('POST', `/api/docs-entreprise?folder=${encodeURIComponent(folder)}&name=${encodeURIComponent(name)}`, null, pdf)).json();
  const duerp = await up('Obligations légales/Document unique (DUERP)', 'DUERP 2026.pdf');
  const dsn = await up('Social et paie/DSN et accusés de réception', 'Accusé DSN novembre.pdf');
  const plan = await up('Formation/Plan de développement des compétences', 'Plan 2026.pdf');
  assert.equal((await a('POST', '/api/docs-entreprise?folder=Social&name=x.exe', null, Buffer.from('MZ'))).status, 400);
  await s('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  await m('POST', '/api/login', { email: 'paul@d.re', password: 'Zt-essai-2026!' });
  const ls = await (await s('GET', '/api/docs-entreprise')).json();
  assert.deepEqual(ls.docs.map((x) => x.id), [duerp.id], 'le salarié ne voit que les dossiers ouverts à tous');
  assert.ok(!ls.folders.some((f) => f.path.startsWith('Social')), 'il ne voit même pas le nom des dossiers fermés');
  assert.equal((await s('GET', `/api/docs-entreprise/${dsn.id}/file`)).status, 404);
  assert.equal((await s('GET', `/api/docs-entreprise/${duerp.id}/file`)).status, 200);
  const lm = await (await m('GET', '/api/docs-entreprise')).json();
  assert.deepEqual(lm.docs.map((x) => x.id).sort(), [duerp.id, plan.id].sort(), 'le responsable voit aussi les dossiers « responsables »');
  assert.equal((await s('POST', `/api/docs-entreprise?folder=Notes%20de%20service&name=a.pdf`, null, pdf)).status, 403);
  // Ouvrir un dossier à tous, avec rappel légal si on ferme un dossier obligatoire
  await a('PUT', '/api/docs-entreprise-dossiers', { path: 'Social et paie/DSN et accusés de réception', visibility: 'all' });
  assert.equal((await (await s('GET', '/api/docs-entreprise')).json()).docs.length, 2);
  const w = await (await a('PUT', '/api/docs-entreprise-dossiers', { path: 'Obligations légales/Document unique (DUERP)', visibility: 'admin' })).json();
  assert.match(w.warning, /disposition des salariés/);
  assert.equal((await s('GET', `/api/docs-entreprise/${duerp.id}/file`)).status, 404);

  // Versions : le salarié ne voit que la plus récente ; les PV s'additionnent ; l'administrateur peut corriger
  const LA = "Vie de l'entreprise/Livret d'accueil", PV = 'Représentants du personnel (CSE)/Procès-verbaux';
  const l1 = await up(LA, "Livret d'accueil 2023.pdf"), l2 = await up(LA, "Livret d'accueil mise à jour mars 2025.pdf"), l3 = await up(LA, 'Livret_accueil_v2.pdf');
  await up(PV, 'PV CSE janvier 2025.pdf'); await up(PV, 'PV CSE mars 2025.pdf');
  let sv = (await (await s('GET', '/api/docs-entreprise')).json()).docs;
  assert.deepEqual(sv.filter((x) => x.folder === LA).map((x) => x.id), [l2.id]);
  assert.equal(sv.filter((x) => x.folder === PV).length, 2);
  assert.deepEqual(sv.filter((x) => x.folder === PV).map((x) => x.title), ['PV CSE mars 2025', 'PV CSE janvier 2025'], 'plus récent d\'abord');
  assert.equal((await s('GET', `/api/docs-entreprise/${l1.id}/file`)).status, 404);
  const av = (await (await a('GET', '/api/docs-entreprise')).json()).docs.filter((x) => x.folder === LA);
  assert.equal(av.length, 3); assert.equal(av.filter((x) => x.old).length, 2); assert.equal(av.find((x) => !x.old).id, l2.id);
  await a('PUT', `/api/docs-entreprise/${l1.id}`, { version_state: 'current' });
  sv = (await (await s('GET', '/api/docs-entreprise')).json()).docs;
  assert.deepEqual(sv.filter((x) => x.folder === LA).map((x) => x.id), [l1.id]);
  assert.equal((await s('GET', `/api/docs-entreprise/${l3.id}/file`)).status, 404);

  // Coffre-fort du salarié : document réservé RH
  const q = new URLSearchParams({ employee_id: String(e.id), kind: 'courrier', title: 'Préparation entretien', hr_only: '1' });
  assert.equal((await a('POST', `/api/documents/upload?${q}&action=sign`, null, pdf)).status, 400, 'pas de signature sur un document caché');
  await a('POST', `/api/documents/upload?${q}`, null, pdf);
  const q2 = new URLSearchParams({ employee_id: String(e.id), kind: 'courrier', title: 'Attestation employeur' });
  await a('POST', `/api/documents/upload?${q2}`, null, pdf);
  const mine = await (await s('GET', '/api/documents')).json();
  assert.deepEqual(mine.map((x) => x.title), ['Attestation employeur']);
  const all = await (await a('GET', '/api/documents?scope=all')).json();
  const hidden = all.find((x) => x.title === 'Préparation entretien');
  assert.equal(hidden.hr_only, 1);
  assert.equal((await s('GET', `/api/documents/${hidden.id}/file`)).status, 404);
  await a('PUT', `/api/documents/${hidden.id}/reserve-rh`, { hr_only: false });
  assert.equal((await (await s('GET', '/api/documents')).json()).length, 2);
});

test('mise à jour des fiches par un tableau à jour : seules les colonnes remplies, aperçu des changements', async (t) => {
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lea = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06', weekly_hours: 28, job_title: 'Formatrice' })).json();
  const kev = await (await a('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2021-02-01', job_title: 'Assistant' })).json();
  await a('PUT', `/api/employees/${kev.id}`, { matricule: 'M042' });
  // Tableau partiel : ni date d'entrée, ni contrat, ni heures ; Kévin reconnu par son matricule malgré une faute dans le nom
  const csv = Buffer.from('Nom;Prénom;Poste;Téléphone pro;Matricule\nHoarau;Léa;Responsable pédagogique;0692 11 22 33;\nPayett;Kevin;Assistant;;M042\n');
  const prev = await (await a('POST', '/api/employees/import', null, csv)).json();
  assert.equal(prev.summary.skipped, 0, JSON.stringify(prev.rows));
  assert.equal(prev.summary.create, 0, 'aucun doublon créé');
  const rl = prev.rows.find((x) => x.existing_id === lea.id);
  assert.equal(rl.action, 'mis à jour');
  assert.deepEqual(rl.changes.map((c) => [c.label, c.before, c.after]), [['Poste', 'Formatrice', 'Responsable pédagogique'], ['Téléphone pro', '—', '0692 11 22 33']]);
  assert.equal(prev.rows.find((x) => x.existing_id === kev.id).action, 'inchangé');
  await a('POST', `/api/employees/import/${prev.token}/apply`);
  const after = (await (await a('GET', '/api/employees')).json()).find((x) => x.id === lea.id);
  assert.equal(after.job_title, 'Responsable pédagogique');
  assert.equal(after.weekly_hours, 28, 'les heures absentes du tableau ne sont pas remises à 35');
  assert.equal(after.start_date, '2020-01-06');
});

test('coordonnées personnelles : lues dans les documents, adresse pro retirée des coordonnées perso', async (t) => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const pdfOf = async (lines) => { const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const p = d.addPage([595, 842]);
    lines.forEach((l, i) => p.drawText(l, { x: 40, y: 800 - i * 18, size: 10, font: f })); return Buffer.from(await d.save()); };
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@acme.re', password: 'Zt-essai-2026!' });
  await a('PUT', '/api/company', { address: '5 rue du Port 97420 Le Port' });
  const lea = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  const kev = await (await a('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2021-02-01' })).json();
  const andy = await (await a('POST', '/api/employees', { first_name: 'Andy', last_name: 'Exemple', start_date: '2022-03-01' })).json();
  // Adresse pro saisie dans la case perso : refusée désormais, et corrigée si elle y est déjà
  assert.equal((await a('PUT', `/api/employees/${andy.id}/perso`, { email: 'andy.com@acme.re' })).status, 400);
  // Contrat (« demeurant au… ») pour Léa, CV pour Kévin
  const contrat = await pdfOf(['CONTRAT DE TRAVAIL A DUREE INDETERMINEE', 'Entre la societe Demo, 5 rue du Port 97420 Le Port, tel 0262 11 22 33,', 'et Mme Lea Hoarau, demeurant au 12 chemin des Lilas, 97411 Saint-Paul, de nationalite francaise.']);
  await a('POST', `/api/documents/upload?employee_id=${lea.id}&kind=contrat&title=Contrat%20CDI`, null, contrat);
  const cv = await pdfOf(['Kevin PAYET', 'Assistant commercial', '3 impasse Bel Air 97430 Le Tampon', 'Tel : 0693 45 67 89', 'kevin.payet974@gmail.com', 'Experiences : contact rh@acme.re']);
  await a('POST', `/api/documents/upload?employee_id=${kev.id}&kind=cv&title=CV`, null, cv);
  const r = await (await a('POST', '/api/employees/perso-depuis-documents', {})).json();
  const byId = Object.fromEntries(r.filled.map((f) => [f.employee_id, f.fields]));
  assert.deepEqual(byId[lea.id], ['adresse']);
  assert.deepEqual(byId[kev.id], ['e-mail', 'téléphone', 'adresse']);
  const pl = await (await a('GET', `/api/employees/${lea.id}/perso`)).json();
  assert.equal(pl.address, '12 chemin des Lilas'); assert.equal(pl.postal_code, '97411'); assert.equal(pl.city, 'Saint-Paul');
  const pk = await (await a('GET', `/api/employees/${kev.id}/perso`)).json();
  assert.equal(pk.email, 'kevin.payet974@gmail.com'); assert.equal(pk.phone, '0693 45 67 89');
  // Rien n'est remplacé : un deuxième passage ne change rien
  assert.equal((await (await a('POST', '/api/employees/perso-depuis-documents', {})).json()).filled.length, 0);
});

test('adresse pro rangée par erreur dans les coordonnées perso : remise en pro', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db).listen(0); t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`; let cookie = '';
  const a = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r; };
  await a('POST', '/api/signup', { companyName: 'Acmeplus Réunion', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'gerante@gmail.com', password: 'Zt-essai-2026!' });
  const andy = await (await a('POST', '/api/employees', { first_name: 'Andy', last_name: 'Exemple', start_date: '2022-03-01' })).json();
  const { encrypt } = require('../src/lib/secret');
  db.prepare('UPDATE employees SET perso_enc = ? WHERE id = ?').run(encrypt(JSON.stringify({ email: 'andy.communication@acmeplus.re', city: 'Saint-Denis' })), andy.id);
  const r = await (await a('POST', '/api/employees/perso-depuis-documents', {})).json();
  assert.deepEqual(r.moved, ['Andy EXEMPLE']);
  const p = await (await a('GET', `/api/employees/${andy.id}/perso`)).json();
  assert.equal(p.email, undefined); assert.equal(p.city, 'Saint-Denis');
  assert.equal((await (await a('GET', '/api/employees')).json()).find((x) => x.id === andy.id).email_pro, 'andy.communication@acmeplus.re');
  assert.equal((await a('PUT', `/api/employees/${andy.id}/perso`, { email: 'andy@acmeplus.re' })).status, 400);
  assert.equal((await a('PUT', `/api/employees/${andy.id}/perso`, { email: 'andy974@gmail.com' })).status, 200);
});

test('affichage obligatoire : complété depuis les documents importés, sans rien remplacer', async (t) => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const pdfOf = async (lines) => { const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const p = d.addPage([595, 842]);
    lines.forEach((l, i) => p.drawText(l, { x: 40, y: 800 - i * 18, size: 10, font: f })); return Buffer.from(await d.save()); };
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@acme.re', password: 'Zt-essai-2026!' });
  const lea = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  // Déjà saisi : ne doit pas être remplacé
  await a('PUT', '/api/affichage/info', { inspection: { telephone: '0262 00 00 01' } });
  const reglement = await pdfOf(['REGLEMENT INTERIEUR', 'Horaires collectifs : du lundi au vendredi de 8 h 00 a 12 h 00 et de 13 h 00 a 16 h 00.',
    'Le repos hebdomadaire est le dimanche.', 'La periode de prise des conges payes va du 1er mai au 31 octobre.',
    "L'ordre des departs est fixe par l'employeur selon la situation de famille et l'anciennete.",
    'Inspection du travail : DEETS, 112 rue de la Republique, 97488 Saint-Denis Cedex, Tel. 0262 94 07 07.', 'Inspectrice competente : Mme Payet.',
    'Convention collective nationale des organismes de formation (IDCC 1516).']);
  assert.equal((await a('POST', `/api/docs-entreprise?folder=${encodeURIComponent('Obligations légales/Règlement intérieur')}&name=reglement.pdf`, null, reglement)).status, 201);
  const att = await pdfOf(['ATTESTATION DE SUIVI', 'SANTE TRAVAIL EXEMPLE service de prevention et de sante au travail', '5 avenue de la Victoire 97400 Saint-Denis Tel : 0262 30 30 30']);
  await a('POST', `/api/documents/upload?employee_id=${lea.id}&kind=medecine&title=Attestation%20de%20suivi`, null, att);
  const r = await (await a('POST', '/api/affichage/auto-remplir')).json();
  const got = Object.fromEntries(r.filled.map((f) => [`${f.item}.${f.field}`, f.value]));
  assert.equal(got['conges.periode'], 'Du 1er mai au 31 octobre');
  assert.match(got['horaires.horaires'], /lundi au vendredi de 8 h 00/);
  assert.match(got['horaires.horaires'], /dimanche/);
  assert.match(got['conges.ordre'], /anciennete/);
  assert.equal(got['inspection.adresse'], '112 rue de la Republique, 97488 Saint-Denis Cedex');
  assert.equal(got['inspection.nom'], 'Mme Payet');
  assert.equal(got['inspection.telephone'], undefined);
  assert.match(got['convention.intitule'], /IDCC 1516/);
  assert.equal(got['medecine.adresse'], '5 avenue de la Victoire, 97400 Saint-Denis');
  assert.equal(got['medecine.telephone'], '0262 30 30 30');
  assert.ok(r.missing.some((m) => /Référent/.test(m)));
  const aff = await (await a('GET', '/api/affichage')).json();
  assert.equal(aff.items.find((x) => x.key === 'inspection').values.telephone, '0262 00 00 01');
  // Deuxième passage : rien de nouveau
  assert.equal((await (await a('POST', '/api/affichage/auto-remplir')).json()).filled.length, 0);
});

test('badgeage : rappels au salarié, journée en cours, congé sur un jour planifié', async (t) => {
  const sent = [];
  let now = new Date('2027-03-01T04:20:00Z'); // lundi 08:20 à La Réunion
  const server = createApp(openDb(':memory:'), { noTimers: true, now: () => now, pushSender: async (sub, payload) => { sent.push({ endpoint: sub.endpoint, ...JSON.parse(payload) }); } }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]; return r.json(); }; };
  const a = client(), l = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lea = await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2025-01-06', leave_balance_days: 20 });
  await a('POST', `/api/employees/${lea.id}/account`, { email: 'l@d.re', password: 'Zt-essai-2026!', role: 'employee' });
  await l('POST', '/api/login', { email: 'l@d.re', password: 'Zt-essai-2026!' });
  await l('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://push.exemple/lea', keys: { p256dh: 'k', auth: 'a' } } });
  for (const date of ['2027-03-01', '2027-03-02']) await a('POST', '/api/shifts', { employee_id: lea.id, date, start_time: '08:00', end_time: '12:00', break_minutes: 0 });
  await a('POST', '/api/shifts/publish', { week: '2027-03-01' });
  const app = server._events.request; // application Express
  const tick = async () => { const r = app.locals.timeReminders(now); await new Promise((x) => setTimeout(x, 60)); return r; };
  // 08:20 sans badgeage d'arrivée : un rappel, une seule fois
  assert.deepEqual((await tick()).map((x) => x.kind), ['in_missing_15']);
  assert.equal((await tick()).length, 0);
  assert.equal(sent.filter((x) => x.endpoint === 'https://push.exemple/lea').length, 1);
  assert.match(sent[0].body, /08:00/);
  // Arrivée badgée (correction) à 08:25 : journée en cours, ce n'est pas un oubli
  await a('POST', '/api/punches/correction', { employee_id: lea.id, type: 'in', ts: '2027-03-01T08:25:00+04:00', note: 'Oubli de badgeage' });
  now = new Date('2027-03-01T06:00:00Z');
  const att = await a('GET', `/api/attendance?employee_id=${lea.id}&week=2027-03-01`);
  const d1 = att.rows[0].days.find((d) => d.date === '2027-03-01');
  assert.equal(d1.live_since, '08:25'); assert.equal(d1.status, 'en_cours'); assert.equal(d1.anomaly, false); assert.equal(d1.actual_minutes, 95);
  assert.equal((await a('GET', `/api/timesheet?employee_id=${lea.id}&from=2027-03-01&to=2027-03-01`)).anomalies.length, 0);
  // 12:40 toujours pas de départ : rappel de départ
  now = new Date('2027-03-01T08:40:00Z');
  assert.deepEqual((await tick()).map((x) => x.kind), ['out_missing']);
  // Congé validé le mardi : pas d'écart, pas de rappel
  const lv = await l('POST', '/api/leaves', { type: 'CP', start_date: '2027-03-02', end_date: '2027-03-02' });
  await a('POST', `/api/leaves/${lv.id}/decide`, { status: 'approved' });
  now = new Date('2027-03-03T06:00:00Z');
  const d2 = (await a('GET', `/api/attendance?employee_id=${lea.id}&week=2027-03-01`)).rows[0].days.find((d) => d.date === '2027-03-02');
  assert.equal(d2.status, 'absence'); assert.equal(d2.diff_minutes, null); assert.equal(d2.planned_minutes, 0); assert.equal(d2.absence_minutes, 240);
  now = new Date('2027-03-02T04:30:00Z');
  assert.equal((await tick()).length, 0);
  // Mercredi sans planning : arrivée badgée, pas de départ à 19 h → rappel quand même
  await a('POST', '/api/punches/correction', { employee_id: lea.id, type: 'in', ts: '2027-03-03T09:00:00+04:00', note: 'Arrivée badgée' });
  now = new Date('2027-03-03T15:10:00Z'); // 19:10 à La Réunion
  assert.deepEqual((await tick()).map((x) => x.kind), ['out_missing']);
  // Le salarié demande la correction de son oubli ; le responsable l'accepte : le départ est ajouté
  now = new Date('2027-03-04T05:00:00Z');
  assert.ok((await l('POST', '/api/punch-fix', { date: '2027-03-03', type: 'out', time: '17:00', reason: '' })).error, 'motif obligatoire');
  assert.ok((await l('POST', '/api/punch-fix', { date: '2027-03-09', type: 'out', time: '17:00', reason: 'futur' })).error, 'pas dans le futur');
  const fx = await l('POST', '/api/punch-fix', { date: '2027-03-03', type: 'out', time: '17:00', reason: 'Téléphone déchargé' });
  assert.ok(fx.id);
  assert.equal((await a('GET', '/api/time-requests/count')).pending, 1);
  const pend = await a('GET', '/api/punch-fix?status=pending');
  assert.equal(pend.length, 1); assert.equal(pend[0].label, 'Départ oublié');
  assert.ok((await l('POST', `/api/punch-fix/${fx.id}/decide`, { status: 'approved' })).error, 'le salarié ne valide pas lui-même');
  assert.equal((await a('POST', `/api/punch-fix/${fx.id}/decide`, { status: 'approved' })).ok, true);
  assert.equal((await a('GET', `/api/timesheet?employee_id=${lea.id}&from=2027-03-03&to=2027-03-03`)).anomalies.length, 0);
  assert.equal((await l('GET', '/api/punch-fix'))[0].status, 'approved');
  // Mes demandes : la correction acceptée et une demande de congé en attente, au même endroit
  const lv2 = await l('POST', '/api/leaves', { type: 'CP', start_date: '2027-03-15', end_date: '2027-03-15' });
  const md = await l('GET', '/api/me/demandes');
  assert.equal(md.items[0].kind, 'conge', 'les demandes en cours d\'abord'); assert.equal(md.items[0].can_cancel, true);
  assert.ok(md.items.some((x) => x.kind === 'correction' && x.status === 'approved'));
  assert.equal(md.pending, 1);
  assert.ok(lv2.id);
  // Alerte au service RH : arrivée non badgée 1 h après le début prévu (jeudi)
  await a('POST', '/api/shifts', { employee_id: lea.id, date: '2027-03-04', start_time: '08:00', end_time: '12:00', break_minutes: 0 });
  await a('POST', '/api/shifts/publish', { week: '2027-03-01' });
  now = new Date('2027-03-04T05:10:00Z'); // 09:10
  assert.deepEqual((await tick()).map((x) => x.kind).sort(), ['in_missing_15', 'rh_in_missing']);
  // Alertes RH désactivées : plus d'alerte au service RH
  await a('PUT', '/api/company', { rh_alerts: false });
  await a('POST', '/api/shifts', { employee_id: lea.id, date: '2027-03-05', start_time: '08:00', end_time: '12:00', break_minutes: 0 });
  await a('POST', '/api/shifts/publish', { week: '2027-03-01' });
  now = new Date('2027-03-05T05:10:00Z');
  assert.deepEqual((await tick()).map((x) => x.kind), ['in_missing_15']);
});

test('matériel : le salarié demande sa fiche de remise et la signe dans son coffre-fort', async (t) => {
  const client = setup(t); const a = client(), s = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const e = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  await a('POST', `/api/employees/${e.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!', role: 'employee' });
  await s('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  assert.equal((await s('POST', '/api/me/materiel/fiche')).status, 400);
  assert.equal((await a('PUT', '/api/materiel-tableau', { employee_id: e.id, item: 'telephone', state: 'oui' })).status, 200);
  const r = await s('POST', '/api/me/materiel/fiche');
  assert.equal(r.status, 201);
  const { document_id: id } = await r.json();
  // Deuxième demande : la même fiche, pas un doublon
  assert.deepEqual(await (await s('POST', '/api/me/materiel/fiche')).json(), { document_id: id, existing: true });
  const docs = await (await s('GET', '/api/documents')).json();
  const d = (docs.documents || docs).find((x) => x.id === id);
  assert.equal(d.action, 'sign'); assert.equal(d.folder, 'Matériel');
});

test('import en lot : documents de l\'entreprise reconnus et rangés, confidentiels réservés aux administrateurs', async (t) => {
  const client = setup(t); const a = client(), s = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const e = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  await a('POST', `/api/employees/${e.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!', role: 'employee' });
  await s('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  const pdf = (n) => Buffer.from(`%PDF-1.4\n% document fictif ${n}\n%%EOF\n`);
  const imp = async (filename, path, extra = '') => (await a('POST', `/api/import/fichier?filename=${encodeURIComponent(filename)}&path=${encodeURIComponent(path)}&batch=t${extra}`, null, pdf(filename))).json();
  const liv = await imp('Livret_accueil_salaries_DEMO_v2.pdf', 'RH/Livret_accueil_salaries_DEMO_v2.pdf');
  assert.equal(liv.stored, true); assert.equal(liv.company, true); assert.equal(liv.folder, "Vie de l'entreprise/Livret d'accueil"); assert.equal(liv.visibility, 'all');
  const cha = await imp('Charte_IA_DEMO_Annexe1_v7.pdf', 'Charte_IA_DEMO_Annexe1_v7.pdf');
  assert.equal(cha.folder, "Vie de l'entreprise/Chartes et politiques internes");
  const dir = await imp('Bilan 2025.pdf', 'Direction/Bilan 2025.pdf');
  assert.equal(dir.folder, 'Juridique et assurances'); assert.equal(dir.visibility, 'admin');
  const conf = await imp('Note stratégie.pdf', 'Direction/Note stratégie.pdf');
  assert.equal(conf.folder, 'Direction (confidentiel)'); assert.equal(conf.visibility, 'admin');
  // Document signé d'une personne inconnue : jamais exposé à tous, reste à rattacher
  const signee = await imp('Charte informatique signée.pdf', 'Charte informatique signée.pdf');
  assert.equal(signee.stored, false); assert.match(signee.reason, /non reconnu/);
  // Rangement manuel dans un dossier de l'entreprise
  const man = await imp('Divers.pdf', 'Divers.pdf', `&company_folder=${encodeURIComponent('Notes de service')}`);
  assert.equal(man.stored, true); assert.equal(man.folder, 'Notes de service');
  // Doublon exact
  assert.equal((await imp('Livret_accueil_salaries_DEMO_v2.pdf', 'Autre/Livret_accueil_salaries_DEMO_v2.pdf')).duplicate, true);
  // La salariée voit le livret et la charte, pas les documents de direction
  const seen = (await (await s('GET', '/api/docs-entreprise')).json()).docs.map((d) => d.title).sort();
  assert.deepEqual(seen, ['Charte_IA_DEMO_Annexe1_v7', 'Divers', 'Livret_accueil_salaries_DEMO_v2']);
});

test('fichiers en double : détection et retrait des copies identiques (jamais un document signé)', async (t) => {
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lea = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  const kev = await (await a('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2020-01-06' })).json();
  const pdf = (n) => Buffer.from(`%PDF-1.4\n% document fictif ${n}\n%%EOF\n`);
  const up = async (emp, title, buf) => (await a('POST', `/api/documents/upload?employee_id=${emp}&kind=autre&title=${encodeURIComponent(title)}`, null, buf)).json();
  await up(lea.id, 'Diplôme', pdf('diplome'));
  await up(lea.id, 'Diplôme (1)', pdf('diplome'));
  await up(lea.id, 'Attestation formation', pdf('formation-a'));
  await up(lea.id, 'Attestation formation v2', pdf('formation-b'));
  await up(kev.id, 'Mutuelle', pdf('mutuelle'));
  await up(lea.id, 'Mutuelle', pdf('mutuelle'));
  const r = await (await a('GET', '/api/documents/doublons')).json();
  assert.equal(r.checked, 6);
  assert.equal(r.same.length, 1); assert.equal(r.same[0].keep.title, 'Diplôme'); assert.equal(r.same[0].copies[0].title, 'Diplôme (1)');
  assert.equal(r.across.length, 1); assert.equal(r.across[0].files.length, 2);
  assert.equal(r.near.length, 1); assert.equal(r.near[0].files.length, 2);
  assert.equal(r.removable, 1);
  assert.equal((await (await a('POST', '/api/documents/doublons/nettoyer')).json()).removed, 1);
  const after = await (await a('GET', '/api/documents/doublons')).json();
  assert.equal(after.same.length, 0); assert.equal(after.checked, 5);
});

test('fiches complétées depuis les documents : brut, IBAN (à confirmer), visite médicale, justificatif de mutuelle', async (t) => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const pdfOf = async (lines) => { const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const p = d.addPage([595, 842]);
    lines.forEach((l, i) => p.drawText(l, { x: 40, y: 800 - i * 18, size: 10, font: f })); return Buffer.from(await d.save()); };
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lea = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  const kev = await (await a('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2021-02-01', mutuelle: 'dispense' })).json();
  const up = async (emp, kind, title, buf) => a('POST', `/api/documents/upload?employee_id=${emp}&kind=${kind}&title=${encodeURIComponent(title)}`, null, buf);
  await up(lea.id, 'bulletin', 'Paie mars 2026', await pdfOf(['BULLETIN DE PAIE', 'Periode : mars 2026', 'Salaire de base 151,67 13,8460 2 100,00', 'Prime 50,00']));
  await up(lea.id, 'medecine', 'Attestation de suivi', await pdfOf(['ATTESTATION DE SUIVI', 'Visite d information et de prevention du 12/01/2026']));
  await up(kev.id, 'contrat', 'Contrat CDI', await pdfOf(['CONTRAT DE TRAVAIL', 'Le salarie percevra une remuneration brute mensuelle de 1 850,00 euros.']));
  await up(kev.id, 'mutuelle', 'Dispense mutuelle', await pdfOf(['DEMANDE DE DISPENSE', 'Je suis deja couvert par la mutuelle de mon conjoint (attestation jointe).']));
  // RIB importé en lot : lu à l'import
  const rib = await pdfOf(['RELEVE D IDENTITE BANCAIRE', 'Titulaire : Lea Hoarau', 'IBAN FR76 3000 6000 0112 3456 7890 189', 'BIC AGRIFRPP']);
  const imp = await (await a('POST', `/api/import/fichier?filename=${encodeURIComponent('RIB Léa Hoarau.pdf')}&path=RIB.pdf&batch=t`, null, rib)).json();
  assert.equal(imp.kind, 'rib');
  assert.ok(imp.filled.some((f) => /IBAN FR76/.test(f)));
  const r = await (await a('POST', '/api/employees/completer-depuis-documents', {})).json();
  const of = (id) => r.filled.filter((f) => f.employee_id === id).flatMap((f) => f.fields).join(' | ');
  assert.match(of(lea.id), /salaire de base 2.100,00/); assert.match(of(lea.id), /visite médicale du 12\/01\/2026/);
  assert.match(of(kev.id), /salaire de base 1.850,00/); assert.match(of(kev.id), /justificatif de dispense/);
  const emps = await (await a('GET', '/api/employees')).json();
  const L = emps.find((e) => e.id === lea.id), K = emps.find((e) => e.id === kev.id);
  assert.equal(L.base_salary_cents, 210000); assert.equal(L.medical_visit_date, '2026-01-12'); assert.equal(L.has_iban, true);
  assert.equal(K.base_salary_cents, 185000); assert.equal(K.mutuelle_proof, 1);
  // Rien n'est remplacé au second passage
  assert.equal((await (await a('POST', '/api/employees/completer-depuis-documents', {})).json()).filled.length, 0);
});

test('reste à faire sur les fiches : raison (document manquant, scan illisible, action du salarié) et action', async (t) => {
  const { PDFDocument } = require('pdf-lib');
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lea = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06', mutuelle: 'dispense' })).json();
  const old = await (await a('POST', '/api/employees', { first_name: 'Paul', last_name: 'Parti', start_date: '2019-01-06' })).json();
  await a('PUT', `/api/employees/${old.id}`, { ...old, active: 0 });
  // Un RIB scanné : un PDF sans aucun texte
  const d = await PDFDocument.create(); d.addPage([595, 842]);
  await a('POST', `/api/documents/upload?employee_id=${lea.id}&kind=rib&title=${encodeURIComponent('RIB scanné')}`, null, Buffer.from(await d.save()));
  const r = await (await a('GET', '/api/employees/a-completer')).json();
  assert.ok(!r.employees.some((e) => e.employee_id === old.id), 'les anciens salariés ne sont pas listés');
  const L = r.employees.find((e) => e.employee_id === lea.id);
  const it = (f) => L.items.find((i) => i.field === f);
  assert.equal(it('iban').reason, 'employee', 'RIB : action du salarié, pas de l\'administrateur');
  assert.equal(it('medical').reason, 'none');
  assert.equal(it('mutuelle_proof').reason, 'none');
  assert.equal(it('ebulletin').reason, 'employee'); assert.match(it('ebulletin').todo, /Accès des salariés/);
  assert.ok(r.total >= 2, 'visite médicale et justificatif de dispense restent à faire');
});

test('lecture des scans par l\'IA : option à activer, cases vides remplies, IBAN à confirmer, document lu une seule fois', async (t) => {
  const { PDFDocument } = require('pdf-lib');
  const scan = async (w) => { const d = await PDFDocument.create(); d.addPage([w, 842]); return Buffer.from(await d.save({ useObjectStreams: false })); };
  const sent = [];
  const anthropic = { messages: { create: async (req) => {
    sent.push(req);
    const pdf = Buffer.from(req.messages[0].content[0].source.data, 'base64').toString('latin1');
    const x = /MediaBox \[\s*0 0 600/.test(pdf)
      ? { type_document: 'rib', iban: 'FR76 3000 6000 0112 3456 7890 189', titulaire_du_compte: 'L HOARAU', date_visite: null, salaire_base_mensuel_brut: null, justificatif_de_dispense: false }
      : { type_document: 'visite_medicale', iban: null, titulaire_du_compte: null, date_visite: '2026-03-02', salaire_base_mensuel_brut: null, justificatif_de_dispense: false };
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(x) }] };
  } } };
  const server = createApp(openDb(':memory:'), { anthropic }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const a = async (m, u, b, raw) => { const r = await fetch(base + u, { method: m, headers: { Cookie: cookie, 'Content-Type': raw ? 'application/pdf' : 'application/json' }, body: raw || (b === undefined ? undefined : JSON.stringify(b)) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r; };
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lea = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  await a('POST', `/api/documents/upload?employee_id=${lea.id}&kind=rib&title=RIB`, null, await scan(600));
  await a('POST', `/api/documents/upload?employee_id=${lea.id}&kind=autre&title=Scan_0012`, null, await scan(595));
  // Désactivée par défaut : rien n'est envoyé
  assert.equal((await a('POST', '/api/lecture-ia/lancer', {})).status, 400);
  assert.equal(sent.length, 0);
  await a('PUT', '/api/lecture-ia', { enabled: true });
  const st = await (await a('GET', '/api/lecture-ia')).json();
  assert.equal(st.enabled, true); assert.equal(st.pending, 2);
  const r = await (await a('POST', '/api/lecture-ia/lancer', {})).json();
  assert.equal(r.read, 2);
  const fields = r.filled.flatMap((f) => f.fields).join(' | ');
  assert.match(fields, /IBAN FR76.*à son nom/); assert.match(fields, /visite médicale du 02\/03\/2026/);
  // Le nom du salarié n'est jamais envoyé
  assert.ok(!JSON.stringify(sent.map((s) => s.messages[0].content[1])).includes('Hoarau'));
  const L = (await (await a('GET', '/api/employees')).json()).find((e) => e.id === lea.id);
  assert.equal(L.has_iban, true); assert.ok(L.iban_checked_at, 'RIB au nom du salarié : confirmé'); assert.equal(L.medical_visit_date, '2026-03-02');
  // Second passage : rien à relire
  assert.equal((await (await a('GET', '/api/lecture-ia')).json()).pending, 0);
  // Registre RGPD : la lecture y figure
  const reg = require('../src/lib/rgpd').registre({ lectureIa: true });
  assert.ok(reg.some((x) => /scannés/.test(x.nom)));
});

test('salaires : document commun ignoré, lecture stricte du bulletin, contrôle et correction', async (t) => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const pdfOf = async (lines) => { const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica); const p = d.addPage([595, 842]);
    lines.forEach((l, i) => p.drawText(l, { x: 40, y: 800 - i * 18, size: 10, font: f })); return Buffer.from(await d.save()); };
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const mk = async (f, l) => (await (await a('POST', '/api/employees', { first_name: f, last_name: l, start_date: '2020-01-06' })).json());
  const e1 = await mk('Léa', 'Un'), e2 = await mk('Max', 'Deux'), e3 = await mk('Zoé', 'Trois');
  const up = async (emp, kind, title, buf) => a('POST', `/api/documents/upload?employee_id=${emp}&kind=${kind}&title=${encodeURIComponent(title)}`, null, buf);
  // Le même document (grille, note) déposé chez les trois : ne doit jamais donner un salaire
  const grille = await pdfOf(['GRILLE DES SALAIRES', 'Salaire de base 3 989,54']);
  for (const e of [e1, e2, e3]) await up(e.id, 'bulletin', 'Grille', grille);
  // Un vrai bulletin pour e1
  await up(e1.id, 'bulletin', 'Paie mars 2026', await pdfOf(['BULLETIN DE PAIE', 'Salaire de base 151,67 13,8460 2 100,00', 'Total brut 2 150,00']));
  await a('POST', '/api/employees/completer-depuis-documents', {});
  let emps = await (await a('GET', '/api/employees')).json();
  const g = (id) => emps.find((e) => e.id === id);
  assert.equal(g(e1.id).base_salary_cents, 210000);
  assert.ok(g(e1.id).base_salary_src, 'origine notée');
  assert.equal(g(e2.id).base_salary_cents, null); assert.equal(g(e3.id).base_salary_cents, null);
  // Contrôle : e2 a un salaire faux saisi, e1 lu automatiquement
  await a('PUT', `/api/employees/${e2.id}`, { ...g(e2.id), base_salary: '9999' });
  const c = await (await a('GET', '/api/salaires/controle')).json();
  const row = (id) => c.rows.find((x) => x.employee_id === id);
  assert.ok(row(e1.id).flags.includes('automatique')); assert.equal(row(e1.id).read.value_cents, 210000);
  assert.equal(row(e2.id).src, null);
  // Le todo signale le salaire lu à vérifier
  const todo = await (await a('GET', '/api/employees/a-completer')).json();
  assert.ok(todo.employees.find((x) => x.employee_id === e1.id).items.some((i) => i.field === 'gross_check'));
  // Confirmer, corriger, vider
  await a('POST', '/api/salaires/controle', { action: 'confirm', employee_id: e1.id });
  await a('POST', '/api/salaires/controle', { action: 'set', employee_id: e2.id, value: '1 850,50' });
  await a('POST', '/api/salaires/controle', { action: 'clear', employee_id: e3.id });
  emps = await (await a('GET', '/api/employees')).json();
  assert.equal(g(e1.id).base_salary_src, null); assert.equal(g(e2.id).base_salary_cents, 185050);
  // Apprenti à 3 989,54 € : signalé
  const ap = await (await a('POST', '/api/employees', { first_name: 'Noé', last_name: 'Appr', start_date: '2025-09-01', contract_type: 'APPRENTISSAGE', end_date: '2027-08-31', base_salary: '3989.54' })).json();
  assert.ok(ap.id, JSON.stringify(ap));
  const c2 = await (await a('GET', '/api/salaires/controle')).json();
  assert.ok(c2.rows.find((x) => x.employee_id === ap.id).flags.includes('apprenti'));
  assert.ok(c2.suspect_ids.includes(ap.id));
});

test('lecture des scans par l\'IA : une erreur (clé refusée) est expliquée et les documents restent à lire', async (t) => {
  const { PDFDocument } = require('pdf-lib');
  const d = await PDFDocument.create(); d.addPage([600, 842]);
  let calls = 0;
  const anthropic = { messages: { create: async () => { calls++; const e = new Error('invalid x-api-key'); e.status = 401; throw e; } } };
  const server = createApp(openDb(':memory:'), { anthropic }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const a = async (m, u, b, raw) => { const r = await fetch(base + u, { method: m, headers: { Cookie: cookie, 'Content-Type': raw ? 'application/pdf' : 'application/json' }, body: raw || (b === undefined ? undefined : JSON.stringify(b)) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r; };
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lea = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  await a('POST', `/api/documents/upload?employee_id=${lea.id}&kind=rib&title=RIB`, null, Buffer.from(await d.save()));
  await a('PUT', '/api/lecture-ia', { enabled: true });
  const r = await (await a('POST', '/api/lecture-ia/lancer', {})).json();
  assert.equal(r.read, 0); assert.match(r.stop, /clé/);
  assert.equal(calls, 1, 'arrêt dès la première erreur générale');
  assert.equal((await (await a('GET', '/api/lecture-ia')).json()).pending, 1);
  const tst = await (await a('POST', '/api/lecture-ia/test', {})).json();
  assert.equal(tst.ok, false); assert.match(tst.message, /clé/);
});

test('RIB : le salarié enregistre lui-même son IBAN, appliqué tout de suite après son mot de passe', async (t) => {
  const client = setup(t); const a = client(); const s = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lea = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06' })).json();
  await a('POST', `/api/employees/${lea.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!', role: 'employee' });
  await s('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  let b = await (await s('GET', '/api/me/banque')).json();
  assert.equal(b.has_iban, false);
  const pw = 'Zt-essai-2026!';
  assert.equal((await s('POST', '/api/me/banque', { iban: 'FR76 3000 6000 0112 3456 7890 189' })).status, 401, 'mot de passe obligatoire');
  assert.equal((await s('POST', '/api/me/banque', { iban: 'FR76 3000 6000 0112 3456 7890 189', password: 'faux' })).status, 401);
  assert.equal((await s('POST', '/api/me/banque', { iban: 'FR76 3000 6000 0112 3456 7890 188', password: pw })).status, 400, 'clé de contrôle fausse');
  const r = await (await s('POST', '/api/me/banque', { iban: 'FR76 3000 6000 0112 3456 7890 189', password: pw })).json();
  assert.match(r.iban_masked, /189/);
  assert.equal((await s('POST', `/api/me/banque/${r.id}/rib`, null, Buffer.from('%PDF-1.4 rib'))).status, 201);
  b = await (await s('GET', '/api/me/banque')).json();
  assert.equal(b.has_iban, true, 'appliqué tout de suite'); assert.equal(b.pending, null);
  // Le virement n'est pas bloqué : le salarié a confirmé avec son mot de passe
  const emp = (await (await a('GET', '/api/employees')).json()).find((e) => e.id === lea.id);
  assert.equal(emp.has_iban, true);
  assert.equal((await s('POST', '/api/me/banque', { iban: 'FR76 3000 6000 0112 3456 7890 189', password: pw })).status, 400, 'déjà enregistré');
  // Deux changements au plus en 30 jours
  assert.equal((await s('POST', '/api/me/banque', { iban: 'FR14 2004 1010 0505 0001 3M02 606', password: pw })).status, 201);
  assert.equal((await s('POST', '/api/me/banque', { iban: 'FR76 3000 6000 0112 3456 7890 189', password: pw })).status, 400, 'limite atteinte');
  b = await (await s('GET', '/api/me/banque')).json();
  assert.match(b.iban_masked, /606/);
});

test('repartir de zéro : tous les salaires vidés ; IBAN non vérifiés effacés et demandés aux salariés', async (t) => {
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const x = await (await a('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2020-01-06', iban: 'FR7630006000011234567890189' })).json();
  const y = await (await a('POST', '/api/employees', { first_name: 'Paul', last_name: 'Payet', start_date: '2020-01-06', iban: 'FR1420041010050500013M02606' })).json();
  await a('PUT', `/api/employees/${x.id}`, { base_salary: 2100 });
  await a('POST', `/api/employees/${y.id}/iban-confirme`, {});
  const before = (await (await a('GET', '/api/employees')).json());
  assert.ok(before.some((e) => e.iban_masked || e.has_iban || e.iban), 'IBAN présents');
  assert.equal((await a('POST', '/api/salaires/controle', { action: 'clear_all' })).status, 200);
  const cleared = await (await a('POST', '/api/banque/iban-a-demander')).json();
  assert.equal(cleared.cleared, 1, 'seul l\'IBAN non vérifié est effacé');
  const todo = await (await a('GET', '/api/employees/a-completer')).json();
  const lea = todo.employees.find((e) => e.employee_id === x.id);
  assert.ok(lea.items.some((i) => i.field === 'iban'), 'IBAN redevenu à demander');
  assert.ok(!todo.employees.find((e) => e.employee_id === y.id)?.items.some((i) => /iban/.test(i.field)), 'IBAN vérifié gardé');
});

test('badgeage : rappel avant le début et au retour de pause, adresse hors zone, tableau en direct', async (t) => {
  let now = new Date('2027-03-01T03:52:00Z'); // 07:52 à La Réunion
  const sent = [];
  const server = createApp(openDb(':memory:'), { noTimers: true, now: () => now, reverseGeocode: async () => '12 Rue Exemple 97400 Saint-Denis',
    pushSender: async (sub, payload) => { sent.push({ endpoint: sub.endpoint, ...JSON.parse(payload) }); } }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0]; return r.json(); }; };
  const a = client(), l = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await a('PUT', '/api/company', { geoloc_mode: 'optional', punch_mode: 'free' });
  await a('POST', '/api/sites', { name: 'Site Nord', lat: -20.8957, lng: 55.5492, radius_m: 150 });
  await a('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://push.exemple/admin', keys: { p256dh: 'k', auth: 'a' } } });
  const lina = await a('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2025-01-06' });
  const paul = await a('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2025-01-06' });
  await a('POST', `/api/employees/${lina.id}/account`, { email: 'l@d.re', password: 'Zt-essai-2026!', role: 'employee' });
  await l('POST', '/api/login', { email: 'l@d.re', password: 'Zt-essai-2026!' });
  await l('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://push.exemple/lina', keys: { p256dh: 'k', auth: 'a' } } });
  await a('POST', '/api/shifts', { employee_id: lina.id, date: '2027-03-01', start_time: '08:00', end_time: '12:00', break_minutes: 0 });
  await a('POST', '/api/shifts', { employee_id: lina.id, date: '2027-03-01', start_time: '13:00', end_time: '16:00', break_minutes: 0 });
  await a('POST', '/api/shifts', { employee_id: paul.id, date: '2027-03-01', start_time: '08:00', end_time: '16:00', break_minutes: 60 });
  await a('POST', '/api/shifts/publish', { week: '2027-03-01' });
  const app = server._events.request;
  const tick = async () => { const r = app.locals.timeReminders(now); await new Promise((x) => setTimeout(x, 60)); return r.filter((x) => x.employee_id === lina.id).map((x) => x.kind); };
  // 07:52 : rappel avant le début
  assert.deepEqual(await tick(), ['in_soon']);
  // 08:01 : arrivée badgée hors zone → adresse enregistrée, RH prévenus
  now = new Date('2027-03-01T04:01:00Z');
  const p = await l('POST', '/api/punch', { lat: -21.0, lng: 55.3, accuracy: 15 });
  assert.equal(p.in_zone, false);
  await new Promise((x) => setTimeout(x, 80));
  const hz = sent.find((x) => x.endpoint === 'https://push.exemple/admin' && /hors zone/.test(x.title));
  assert.ok(hz, JSON.stringify(sent)); assert.match(hz.body, /12 Rue Exemple/);
  // Tableau en direct à 08:30 : Lina présente hors zone (avec adresse), Paul pas encore badgé
  now = new Date('2027-03-01T04:30:00Z');
  let d = await a('GET', '/api/badgeage/direct');
  const rl = d.rows.find((r) => r.employee_id === lina.id), rp = d.rows.find((r) => r.employee_id === paul.id);
  assert.equal(rl.status, 'hors_zone'); assert.equal(rl.punches[0].place_address, '12 Rue Exemple 97400 Saint-Denis');
  assert.equal(rp.status, 'non_arrive'); assert.equal(rp.late_minutes, 30);
  assert.equal(d.recent_out_of_zone.length, 1);
  // Le salarié voit l'adresse de son badgeage hors zone ; un salarié n'a pas accès au tableau
  assert.equal((await l('GET', '/api/punch/status')).punches_today[0].place_address, '12 Rue Exemple 97400 Saint-Denis');
  assert.ok((await l('GET', '/api/badgeage/direct')).error);
  // 12:02 départ ; 13:10 pas revenue → rappel « retour de pause » ; tableau : en pause avant 13 h
  now = new Date('2027-03-01T08:02:00Z');
  await l('POST', '/api/punch', { lat: -20.8960, lng: 55.5494, accuracy: 15 });
  now = new Date('2027-03-01T08:40:00Z');
  d = await a('GET', '/api/badgeage/direct');
  assert.equal(d.rows.find((r) => r.employee_id === lina.id).status, 'pause');
  now = new Date('2027-03-01T09:10:00Z');
  assert.ok((await tick()).includes('back_1'));
  assert.ok(!(await tick()).includes('back_1'), 'une seule fois');
});

test('stagiaire : pas d\'alerte de visite médicale ni de mutuelle ; fiche restée en CDI corrigée en « Stage »', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const a = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r.json(); };
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const st = await a('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2026-01-05', contract_type: 'CDI', job_title: 'Stagiaire communication' });
  const sal = await a('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2026-01-05', contract_type: 'CDI', job_title: 'Formatrice' });
  const alerts = await a('GET', '/api/alerts');
  const about = (id) => alerts.filter((x) => x.employee_id === id).map((x) => x.title).join(' | ');
  assert.doesNotMatch(about(st.id), /Visite médicale|Mutuelle/);
  assert.match(about(sal.id), /Visite médicale/);
  const todo = await a('GET', '/api/employees/a-completer');
  const it = (todo.employees.find((e) => e.employee_id === st.id)?.items || []).map((i) => i.field);
  assert.ok(!it.includes('medical') && !it.includes('mutuelle') && !it.includes('ebulletin'), it.join(','));
  await a('POST', '/api/contrats/lire-dates');
  assert.equal(db.prepare('SELECT contract_type FROM employees WHERE id = ?').get(st.id).contract_type, 'STAGE');
  assert.equal(db.prepare('SELECT contract_type FROM employees WHERE id = ?').get(sal.id).contract_type, 'CDI');
});

test('CSE : obligatoire seulement après 12 mois consécutifs à 11 salariés ; alerte et notification ; adhésion au service de santé prouvée', async (t) => {
  const { cseThreshold } = require('../src/lib/effectif');
  const mk = (n, start, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: i + 1, active: 1, start_date: start, contract_type: 'CDI', weekly_hours: 35, ...extra }));
  // 12 personnes depuis 14 mois : obligatoire ; 12 personnes depuis 5 mois : à surveiller
  assert.equal(cseThreshold(mk(12, '2025-09-01'), '2026-12-09').reached, true);
  const w = cseThreshold(mk(12, '2026-07-01'), '2026-12-09');
  assert.equal(w.reached, false); assert.equal(w.streak, 5); assert.equal(w.missing, 7);
  // Temps partiels au prorata, stagiaires et apprentis exclus : 12 personnes mais effectif < 11
  const mixed = [...mk(8, '2024-01-01'), ...mk(2, '2024-01-01', { weekly_hours: 17.5 }), ...mk(3, '2024-01-01', { contract_type: 'STAGE' })];
  assert.equal(cseThreshold(mixed, '2026-12-09').reached, false);

  let now = new Date('2026-12-09T08:00:00Z');
  const sent = [];
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => now, pushSender: async (sub, payload) => { sent.push(JSON.parse(payload)); } }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const a = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r.json(); };
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await a('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://push.exemple/admin', keys: { p256dh: 'k', auth: 'a' } } });
  db.prepare("UPDATE employees SET hors_effectif = 1").run();
  const ins = db.prepare("INSERT INTO employees (company_id, first_name, last_name, start_date, contract_type, weekly_hours, active) VALUES (1, ?, ?, ?, 'CDI', 35, 1)");
  for (let i = 0; i < 12; i++) ins.run(`Prenom${i}`, `ZORKAL${i}`, '2026-07-01');
  let o = await a('GET', '/api/obligations');
  assert.equal(o.items.find((x) => x.key === 'cse').status, 'a_surveiller');
  let alerts = (await a('GET', '/api/alerts')).map((x) => x.title).join(' | ');
  assert.doesNotMatch(alerts, /Obligation : Élections/);
  assert.match(alerts, /11 salariés atteint depuis 5 mois/);
  const app = server._events.request;
  assert.deepEqual(app.locals.cseNotices().map((x) => x.kind), ['watch']);
  assert.equal(app.locals.cseNotices().length, 0, 'une seule fois');
  // Un an plus tard : obligatoire
  now = new Date('2027-08-09T08:00:00Z');
  o = await a('GET', '/api/obligations');
  assert.equal(o.items.find((x) => x.key === 'cse').status, 'a_faire');
  assert.deepEqual(app.locals.cseNotices().map((x) => x.kind), ['reached']);
  await new Promise((x) => setTimeout(x, 60));
  assert.ok(sent.some((x) => /CSE obligatoires/.test(x.title)));
  // Adhésion au service de santé au travail notée une fois : reste à jour l'année suivante
  await a('PUT', '/api/obligations/medecine', { date: '2027-01-15', note: 'SISTBI' });
  now = new Date('2028-06-01T08:00:00Z');
  const med = (await a('GET', '/api/obligations')).items.find((x) => x.key === 'medecine');
  assert.equal(med.status, 'a_jour'); assert.equal(med.note, 'SISTBI');
});

test('régularisation : correction proposée (entrée changée en départ, heure du planning), modification et suppression tracées', async (t) => {
  let now = new Date('2026-12-09T08:00:00Z');
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => now }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const a = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return r.json(); };
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const e = await a('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2025-01-06' });
  for (const date of ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08']) await a('POST', '/api/shifts', { employee_id: e.id, date, start_time: '08:00', end_time: '16:00', break_minutes: 60 });
  await a('POST', '/api/shifts/publish', { week: '2026-11-30' }); await a('POST', '/api/shifts/publish', { week: '2026-12-07' });
  const ins0 = db.prepare("INSERT INTO punches (company_id, employee_id, type, ts, in_zone, source) VALUES (1, ?, ?, ?, 1, 'app')");
  const ins = { run: (id, type, ts) => ins0.run(id, type, new Date(ts).toISOString()) };
  ins.run(e.id, 'in', '2026-12-04T08:00:00+04:00'); ins.run(e.id, 'in', '2026-12-04T15:56:00+04:00'); // 15:56 était un départ
  ins.run(e.id, 'in', '2026-12-08T08:14:00+04:00'); // départ oublié
  ins.run(e.id, 'in', '2026-12-03T08:00:00+04:00'); ins.run(e.id, 'out', '2026-12-03T16:00:00+04:00'); // journée normale
  // 07/12 : aucun badgeage
  const r = await a('GET', `/api/regularisations?employee_id=${e.id}&from=2026-12-01&to=2026-12-09`);
  const day = (d) => r.days.find((x) => x.date === d);
  assert.ok(!day('2026-12-03'));
  assert.equal(day('2026-12-04').issues[0].fix[0].kind, 'retype');
  assert.equal(day('2026-12-08').issues[0].fix[0].time, '16:00'); // un seul créneau prévu ce jour-là
  assert.deepEqual(day('2026-12-07').issues[0].fix.map((f) => `${f.type} ${f.time}`), ['in 08:00', 'out 16:00']);
  // Tout corriger d'un coup
  const acts = r.days.flatMap((d) => d.issues.flatMap((i) => i.fix.map((f) => ({ ...f, date: d.date }))));
  assert.equal((await a('POST', '/api/regularisations/appliquer', { employee_id: e.id, actions: acts })).done, 4);
  assert.equal(acts.length, 4);
  assert.equal((await a('GET', `/api/regularisations?employee_id=${e.id}&from=2026-12-01&to=2026-12-09`)).days.length, 0);
  const p1556 = db.prepare("SELECT * FROM punches WHERE ts = ?").get(new Date('2026-12-04T15:56:00+04:00').toISOString());
  assert.equal(p1556.type, 'out'); assert.match(p1556.edited_from, /"type":"in"/);
  // Arrivée badgée à 08:14 mais présente à 08:00 : heure modifiée, origine conservée
  const p814 = db.prepare("SELECT id FROM punches WHERE ts = ?").get(new Date('2026-12-08T08:14:00+04:00').toISOString());
  const up = await a('PUT', `/api/punches/${p814.id}`, { time: '08:00', note: 'Présente à 8 h, badgé en retard' });
  assert.equal(up.ts, new Date('2026-12-08T08:00:00+04:00').toISOString());
  assert.equal((await a('PUT', `/api/punches/${p814.id}`, { time: '08:00' })).error, 'Motif obligatoire');
  assert.ok((await a('DELETE', `/api/punches/${p814.id}`, { note: 'Doublon' })).ok);
});

test('reste à faire : « Rechercher partout » retrouve un document rangé chez un autre salarié', async (t) => {
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const client = setup(t); const a = client();
  await a('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const lina = await (await a('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2020-01-06', contract_type: 'CDI' })).json();
  const paul = await (await a('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2020-01-06', contract_type: 'CDI' })).json();
  const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
  d.addPage([595, 842]).drawText('Attestation de suivi individuel de l\'etat de sante - Madame Lina TESTA - vue le 03/02/2025', { x: 40, y: 700, size: 10, font: f });
  await a('POST', `/api/documents/upload?employee_id=${paul.id}&kind=medecine&title=${encodeURIComponent('Visite médicale')}`, null, Buffer.from(await d.save()));
  const r = await (await a('POST', '/api/employees/a-completer/rechercher', {})).json();
  const hit = r.found.find((x) => x.employee_id === lina.id && x.field === 'medical');
  assert.ok(hit, JSON.stringify(r));
  assert.equal(hit.from, 'Paul EXEMPLO');
  const docs = await (await a('GET', '/api/documents?scope=all')).json();
  assert.equal(docs.find((x) => x.title === 'Visite médicale').first_name, 'Lina', 'document rangé chez Lina');
});
