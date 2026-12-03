'use strict';
process.env.ZOTRH_DATA_KEY = 'c3'.repeat(32);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const until = async (fn, ms = 4000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 50)); } };

test("parcours d'embauche : salarié créé depuis le contrat, mutuelle avant, contrat, documents après, alternance", async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-parc-'));
  process.env.ZOTRH_VAULT = vault;
  const server = createApp(openDb(':memory:'), { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const url = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, type) => {
    const r = await fetch(url + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Camille', lastName: 'Admin', email: 'a@d.re', password: 'Zt-essai-2026!' });

  assert.equal((await admin('PUT', '/api/mutuelle/settings', { organisme: 'Mutuelle Fictive', contrat: 'C-001', champs: ['adresse'] })).status, 200);
  // Réglages : mutuelle avant le contrat, puis règlement intérieur (à lire) et droit à l'image (à signer)
  const ri = (await admin('POST', '/api/modeles', { preset: 'reglement' })).data.id;
  const img = (await admin('POST', '/api/modeles', { preset: 'droit_image' })).data.id;
  assert.equal((await admin('GET', `/api/modeles/${img}`)).data.action, 'sign');
  let cfg = (await admin('PUT', '/api/contrats/parcours', { mutuelle_avant: true, docs: [ri, img, 9999] })).data;
  assert.deepEqual(cfg.docs, [ri, img], 'modèle inconnu ignoré');

  // Contrat d'un nouvel embauché : sa fiche est créée et pré-remplie, une invitation est prête
  const data = { date_debut: '2027-01-04', naissance: '1998-05-02', poste: 'Formatrice', classification: 'B1', categorie: 'employe', heures: 35, salaire: '2100', essai: 2, essai_unite: 'mois' };
  assert.match((await admin('POST', '/api/contrats', { new_employee: { first_name: '', last_name: 'X' }, kind: 'cdi', data })).data.error, /Prénom et nom/);
  let r = await admin('POST', '/api/contrats', { new_employee: { first_name: 'Léa', last_name: 'Hoarau', email: 'lea@d.re' }, kind: 'cdi', data });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const cid = r.data.id, eid = r.data.employee_id;
  assert.match(r.data.invite_url, /invitation=/);
  const emp = (await admin('GET', '/api/employees')).data.find((e) => e.id === eid);
  assert.equal(emp.job_title, 'Formatrice'); assert.equal(emp.start_date, '2027-01-04'); assert.equal(emp.classification, 'B1'); assert.equal(emp.base_salary_cents, 210000); assert.equal(emp.contract_type, 'CDI');
  await lea('POST', `/api/invitations/${r.data.invite_url.split('invitation=')[1]}`, { password: 'motdepasse-lea1' });

  // Signature employeur : le contrat attend la mutuelle
  r = await admin('POST', `/api/contrats/${cid}/send`, { password: 'Zt-essai-2026!', mention: 'Lu et approuvé' });
  assert.equal(r.data.waiting_mutuelle, true); assert.equal(r.data.has_account, true);
  let c = (await admin('GET', '/api/contrats')).data.find((x) => x.id === cid);
  assert.equal(c.status, 'draft'); assert.equal(c.waiting_mutuelle, true);
  assert.deepEqual(c.steps.map((s) => [s.key, s.state]), [['acces', 'fait'], ['dpae', 'a_faire'], ['mutuelle', 'attente'], ['contrat', 'attente'], [`doc${ri}`, 'apres'], [`doc${img}`, 'apres']]);
  assert.equal((await lea('GET', '/api/me/parcours')).data.waiting_mutuelle, true);
  assert.equal((await lea('GET', '/api/documents')).data.length, 0, 'pas encore de contrat dans le coffre-fort');

  // Le salarié fait sa demande d'adhésion : le contrat part tout seul
  r = await lea('POST', '/api/mutuelle/requests', { kind: 'affiliation', infos: { nir: '', adresse: '1 rue Fictive', cp: '97400', ville: 'Saint-Denis' } });
  assert.equal(r.status, 201, 'mutuelle: ' + JSON.stringify(r.data));
  assert.equal((await lea('POST', `/api/mutuelle/requests/${r.data.id}/sign`, { password: 'motdepasse-lea1', consent: true, mention: 'Lu et approuvé' })).status, 200);
  const contrat = await until(async () => (await lea('GET', '/api/documents')).data.find((d) => d.kind === 'contrat'));
  assert.ok(contrat, 'contrat déposé après la mutuelle');
  assert.equal(contrat.action, 'sign');
  assert.equal((await lea('GET', '/api/me/parcours')).data.waiting_mutuelle, false);

  const sign = async (id) => { await lea('GET', `/api/documents/${id}/file`); const x = await lea('POST', `/api/documents/${id}/action`, { password: 'motdepasse-lea1', consent: true, mention: 'Lu et approuvé' }); assert.equal(x.status, 200, JSON.stringify(x.data)); };
  // Le salarié signe son contrat : règlement intérieur et droit à l'image envoyés
  await sign(contrat.id);
  const after = await until(async () => { const d = (await lea('GET', '/api/documents')).data; return d.filter((x) => x.kind === 'modele').length === 2 ? d : null; });
  assert.ok(after, 'documents envoyés après la signature');
  c = (await admin('GET', '/api/contrats')).data.find((x) => x.id === cid);
  assert.equal(c.status, 'signed');
  assert.deepEqual(c.steps.map((s) => s.state), ['fait', 'a_faire', 'fait', 'fait', 'attente', 'attente']);
  const image = after.find((x) => /image/.test(x.title));
  await sign(image.id);
  c = (await admin('GET', '/api/contrats')).data.find((x) => x.id === cid);
  assert.equal(c.steps.find((s) => s.key === `doc${img}`).state, 'fait');

  // Envoi sans attendre la mutuelle (choix de l'employeur)
  r = await admin('POST', '/api/contrats', { new_employee: { first_name: 'Kévin', last_name: 'Payet' }, kind: 'cdi', data });
  assert.equal(r.data.invite_url.length > 0, true);
  r = await admin('POST', `/api/contrats/${r.data.id}/send`, { password: 'Zt-essai-2026!', mention: 'Lu et approuvé', sans_mutuelle: true });
  assert.ok(r.data.document_id, 'contrat envoyé directement');

  // Salarié déjà en poste (nouveau contrat) : la mutuelle ne bloque pas
  const old = (await admin('POST', '/api/employees', { first_name: 'Marie', last_name: 'Grondin', start_date: '2020-09-01' })).data;
  r = await admin('POST', '/api/contrats', { employee_id: old.id, kind: 'cdi', data: { ...data, date_debut: '2026-12-14' } });
  c = (await admin('GET', '/api/contrats')).data.find((x) => x.id === r.data.id);
  assert.equal(c.steps.find((s) => s.key === 'mutuelle').state, 'facultatif');

  // Alternance : mutuelle facultative, convention du CFA rangée dans « Alternance »
  const appr = { date_debut: '2027-01-04', date_fin: '2028-12-31', poste: 'Assistante RH', heures: 35, diplome: 'BTS SAM', organisme: 'CFA Fictif', tuteur: 'Camille Admin', salaire: '1200', annee: 1, naissance: '2006-03-01' };
  r = await admin('POST', '/api/contrats', { new_employee: { first_name: 'Noé', last_name: 'Técher' }, kind: 'apprentissage', data: appr });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const aid = r.data.id;
  c = (await admin('GET', '/api/contrats')).data.find((x) => x.id === aid);
  assert.equal(c.alternance, true);
  assert.equal(c.steps.find((s) => s.key === 'mutuelle').state, 'facultatif');
  assert.equal(c.steps.find((s) => s.key === 'cfa').state, 'a_faire');
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
  assert.equal((await admin('POST', `/api/contrats/${aid}/cfa`, pdf, 'application/pdf')).status, 200);
  assert.equal((await admin('POST', `/api/contrats/${aid}/officiel`, pdf, 'application/pdf')).status, 200);
  c = (await admin('GET', '/api/contrats')).data.find((x) => x.id === aid);
  assert.equal(c.steps.find((s) => s.key === 'cfa').state, 'fait');
  assert.equal(c.status, 'signed');
  const nd = (await admin('GET', '/api/documents?scope=all')).data.filter((d) => d.employee_id === c.employee_id);
  assert.ok(nd.length >= 2 && nd.filter((d) => d.kind !== 'modele').every((d) => d.folder === 'Alternance'), JSON.stringify(nd.map((d) => [d.title, d.folder])));
  assert.equal(nd.filter((d) => d.kind === 'modele').length, 2, 'documents d\'après aussi envoyés à l\'apprenti');
});
