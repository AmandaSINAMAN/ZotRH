'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.ZOTRH_VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-ctr-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const C = require('../src/lib/contrats');

const base = { date_debut: '2027-01-04', poste: 'Formatrice', categorie: 'employe', heures: 35, salaire_cents: 210000, essai: 2, essai_unite: 'mois' };

test('contrôles légaux des contrats', () => {
  assert.deepEqual(C.check('cdi', base, { smicHourly: 12.31 }).errors, []);
  assert.match(C.check('cdi', { ...base, essai: 3 }).errors.join(), /2 mois maximum/);
  assert.deepEqual(C.check('cdi', { ...base, categorie: 'cadre', essai: 4 }).errors, []);
  assert.match(C.check('cdi', { ...base, heures: 20 }).errors.join(), /répartition/);
  assert.match(C.check('cdi', { ...base, heures: 20, repartition: 'lundi-mardi' }).warnings.join(), /24 h/);
  assert.match(C.check('cdi', { ...base, salaire_cents: 150000 }, { smicHourly: 12.31 }).warnings.join(), /SMIC/);
  const cdd = { ...base, motif: 'accroissement', terme: 'precis', date_fin: '2027-03-31', essai: 12, essai_unite: 'jours' };
  assert.deepEqual(C.check('cdd', cdd).errors, [], '3 mois : 12 jours d\'essai maximum');
  assert.match(C.check('cdd', { ...cdd, essai: 15 }).errors.join(), /12 jours maximum/);
  assert.match(C.check('cdd', { ...cdd, essai: 1, essai_unite: 'mois', date_fin: '2027-12-31' }).errors.join(), /31 jours|^$/);
  assert.match(C.check('cdd', { ...cdd, motif: 'remplacement' }).errors.join(), /personne remplacée/);
  assert.match(C.check('cdd', { ...cdd, terme: 'imprecis', duree_min: '3 mois' }).errors.join(), /terme précis/);
  assert.match(C.check('cdd', { ...cdd, date_fin: '2028-12-31', essai: 1, essai_unite: 'jours' }).warnings.join(), /18 mois/);
  assert.match(C.check('avenant', { avenant_type: 'renouvellement', date_effet: '2027-03-01', date_fin: '2027-02-01' }, { employee: { contract_type: 'CDD', start_date: '2027-01-04', end_date: '2027-03-31' } }).errors.join(), /postérieure/);
});

test('contrat : projet, signature employeur, signature salarié, fiche mise à jour, avenant à effet futur', async (t) => {
  let NOW = new Date('2026-12-28T09:00:00+04:00');
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => NOW }).listen(0);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b) => {
    const r = await fetch(url + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  }; };
  const admin = client(), ines = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Camille', lastName: 'Admin', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await admin('PUT', '/api/company', { apply_ccn: '1516' });
  const site = (await admin('POST', '/api/sites', { name: 'Ouest', lat: -21, lng: 55.3, address: '1 rue de l\'Ouest, Saint-Paul' })).data;
  const I = (await admin('POST', '/api/employees', { first_name: 'Inès', last_name: 'Grondin', start_date: '2027-01-04' })).data;
  await admin('POST', `/api/employees/${I.id}/account`, { email: 'ines@d.re', password: 'Zt-essai-2026!' });

  const opt = (await admin('GET', `/api/contrats/options?employee_id=${I.id}`)).data;
  assert.equal(opt.prefill.date_debut, '2027-01-04');
  assert.ok(opt.motifs.remplacement);

  const data = { date_debut: '2027-01-04', poste: 'Chargée de relation apprenants', classification: 'Employée, palier à préciser', categorie: 'employe', heures: 35, salaire: '1950',
    essai: 20, essai_unite: 'jours', site_id: site.id, lieu: 'Site Ouest, Saint-Paul', motif: 'accroissement', motif_precision: 'Rentrée de janvier', terme: 'precis', date_fin: '2027-03-31',
    renouvelable: true, confidentialite: true, adresse: '3 rue Fictive, Saint-Paul' };
  let r = await admin('POST', '/api/contrats', { employee_id: I.id, kind: 'cdd', data });
  assert.equal(r.status, 400); assert.equal(r.data.code, 'CONTRAT_INVALIDE'); assert.match(r.data.error, /12 jours maximum/);
  r = await admin('POST', '/api/contrats', { employee_id: I.id, kind: 'cdd', data: { ...data, essai: 12 } });
  assert.equal(r.status, 201);
  const id = r.data.id;
  assert.equal((await ines('POST', '/api/login', { email: 'ines@d.re', password: 'Zt-essai-2026!' })).status, 200);
  assert.equal((await ines('GET', '/api/contrats')).status, 403);
  let list = (await admin('GET', '/api/contrats')).data;
  assert.match(list[0].alerts.join(), /au plus tard le 06\/01\/2027/);
  const prev = await admin('GET', `/api/contrats/${id}/preview.pdf`);
  assert.equal(prev.data.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await ines('GET', '/api/documents')).data.length, 0, 'projet invisible du salarié');

  assert.equal((await admin('POST', `/api/contrats/${id}/send`, { password: 'faux', mention: 'Lu et approuvé' })).status, 401);
  // Embauche : par défaut le contrat attend la mutuelle ; ici l'employeur l'envoie sans attendre
  r = await admin('POST', `/api/contrats/${id}/send`, { password: 'Zt-essai-2026!', mention: 'Lu et approuvé' });
  assert.equal(r.data.waiting_mutuelle, true);
  r = await admin('POST', `/api/contrats/${id}/send`, { password: 'Zt-essai-2026!', mention: 'Lu et approuvé', sans_mutuelle: true });
  assert.equal(r.status, 200);
  assert.equal((await admin('PUT', `/api/contrats/${id}`, { data })).status, 400, 'plus modifiable une fois envoyé');
  const docs = (await ines('GET', '/api/documents')).data;
  assert.equal(docs[0].title, 'Contrat de travail (CDD) - Inès Grondin');
  assert.equal(docs[0].action, 'sign');

  // Le salarié lit puis signe : la fiche est mise à jour à la date d'effet
  await ines('GET', `/api/documents/${r.data.document_id}/file`);
  NOW = new Date('2027-01-04T08:00:00+04:00');
  assert.equal((await ines('POST', `/api/documents/${r.data.document_id}/action`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' })).status, 200);
  let e = db.prepare('SELECT * FROM employees WHERE id = ?').get(I.id);
  assert.deepEqual([e.contract_type, e.end_date, e.job_title, e.base_salary_cents, e.site_id], ['CDD', '2027-03-31', 'Chargée de relation apprenants', 195000, site.id]);
  assert.match(e.cdd_reason, /Accroissement/);
  list = (await admin('GET', '/api/contrats')).data;
  assert.equal(list[0].status, 'signed');

  // Avenant de renouvellement signé avant le terme, effet au 1er avril : appliqué seulement à cette date
  r = await admin('POST', '/api/contrats', { employee_id: I.id, kind: 'avenant', data: { avenant_type: 'renouvellement', date_effet: '2027-03-20', date_fin: '2027-06-30' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const av = await admin('POST', `/api/contrats/${r.data.id}/send`, { password: 'Zt-essai-2026!', mention: 'Lu et approuvé' });
  await ines('GET', `/api/documents/${av.data.document_id}/file`);
  NOW = new Date('2027-03-10T08:00:00+04:00');
  await ines('POST', `/api/documents/${av.data.document_id}/action`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' });
  assert.equal(db.prepare('SELECT end_date FROM employees WHERE id = ?').get(I.id).end_date, '2027-03-31', 'pas encore en vigueur');
  NOW = new Date('2027-03-20T08:00:00+04:00');
  await admin('GET', '/api/contrats');
  assert.equal(db.prepare('SELECT end_date FROM employees WHERE id = ?').get(I.id).end_date, '2027-06-30');
  // Un 3e renouvellement est signalé
  r = await admin('POST', '/api/contrats', { employee_id: I.id, kind: 'avenant', data: { avenant_type: 'renouvellement', date_effet: '2027-06-01', date_fin: '2027-09-30' } });
  assert.equal(r.status, 201);
  assert.deepEqual(r.data.warnings, []);
  assert.equal((await admin('DELETE', `/api/contrats/${r.data.id}`)).status, 200);
  assert.equal((await admin('DELETE', `/api/contrats/${id}`)).status, 400, 'contrat signé : non annulable');
});

test('apprentissage, stage, contrat aidé et transformation en CDI', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-08-20T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => {
    const raw = Buffer.isBuffer(b);
    const r = await fetch(url + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : raw ? b : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const K = (await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Payet', start_date: '2026-09-01' })).data;
  const opt = (await call('GET', `/api/contrats/options?employee_id=${K.id}`)).data;
  assert.ok(opt.kinds.apprentissage.officiel && opt.prescripteurs.france_travail);
  const app = { date_debut: '2026-09-01', date_fin: '2028-08-31', poste: 'Commercial', naissance: '2006-05-10', organisme: 'CFA fictif', diplome: 'BTS NDRC', tuteur: 'Mme Tutrice', heures: 35, annee: 1, salaire: '500' };
  let r = await call('POST', '/api/contrats', { employee_id: K.id, kind: 'apprentissage', data: app });
  assert.equal(r.status, 400); assert.match(r.data.error, /43 % du SMIC/);
  r = await call('POST', '/api/contrats', { employee_id: K.id, kind: 'apprentissage', data: { ...app, salaire: '900' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.info.pct, 43);
  const fiche = await call('GET', `/api/contrats/${r.data.id}/preview.pdf`);
  assert.equal(fiche.data.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await call('POST', `/api/contrats/${r.data.id}/send`, { password: 'Zt-essai-2026!', mention: 'Lu et approuvé' })).status, 400, 'se signe sur le Cerfa');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  assert.equal((await call('POST', `/api/contrats/${r.data.id}/officiel`, png, 'image/png')).status, 200);
  db.prepare("UPDATE contracts SET applied_at = NULL WHERE id = ?").run(r.data.id);
  await call('GET', '/api/contrats');
  // Effet au 1er septembre : pas encore appliqué le 20 août
  assert.equal(db.prepare('SELECT contract_type FROM employees WHERE id = ?').get(K.id).contract_type, 'CDI');
  db.prepare("UPDATE contracts SET effective_date = '2026-08-01' WHERE id = ?").run(r.data.id);
  await call('GET', '/api/contrats');
  const e = db.prepare('SELECT * FROM employees WHERE id = ?').get(K.id);
  assert.deepEqual([e.contract_type, e.end_date, e.base_salary_cents], ['APPRENTISSAGE', '2028-08-31', 90000]);

  // Stage de plus de 2 mois : gratification minimale, puis attestation de fin de stage
  const N = (await call('POST', '/api/employees', { first_name: 'Noé', last_name: 'Grondin', start_date: '2027-01-04' })).data;
  const st = { date_debut: '2027-01-04', date_fin: '2027-04-30', poste: 'Communication', naissance: '2004-01-01', ecole: 'IUT fictif', tuteur: 'M. Tuteur', heures: 35, gratif_horaire: '4' };
  assert.match((await call('POST', '/api/contrats', { employee_id: N.id, kind: 'stage', data: st })).data.error, /4,50 €/);
  assert.match((await call('POST', '/api/contrats', { employee_id: N.id, kind: 'stage', data: { ...st, date_fin: '2027-08-30' } })).data.error, /6 mois/);
  r = await call('POST', '/api/contrats', { employee_id: N.id, kind: 'stage', data: { ...st, gratif_horaire: '4.50' } });
  assert.equal(r.status, 201);
  await call('POST', `/api/contrats/${r.data.id}/officiel`, png, 'image/png');
  const att = await call('POST', `/api/contrats/${r.data.id}/attestation-stage`, { heures_effectives: 560, gratification_totale: '2520' });
  assert.equal(att.status, 200);

  // Contrat aidé : prescripteur, 20 h minimum, tuteur
  const P = (await call('POST', '/api/employees', { first_name: 'Inès', last_name: 'Hoarau', start_date: '2026-09-01' })).data;
  const pec = { date_debut: '2026-09-01', poste: 'Agent administratif', categorie: 'employe', heures: 18, repartition: 'lun-mer', salaire: '1200', pec_nature: 'cdd', date_fin: '2027-08-31' };
  const err = (await call('POST', '/api/contrats', { employee_id: P.id, kind: 'pec', data: pec })).data.error;
  assert.match(err, /prescripteur/); assert.match(err, /20 heures/); assert.match(err, /tuteur/);
  r = await call('POST', '/api/contrats', { employee_id: P.id, kind: 'pec', data: { ...pec, heures: 26, prescripteur: 'france_travail', tuteur: 'Mme T', convention_num: 'PEC-1' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));

  // Avenant : transformation d'un CDD en CDI
  db.prepare("UPDATE employees SET contract_type = 'CDD', end_date = '2026-12-31' WHERE id = ?").run(P.id);
  r = await call('POST', '/api/contrats', { employee_id: P.id, kind: 'avenant', data: { avenant_type: 'cdi_transfo', date_effet: '2026-08-01' } });
  assert.equal(r.status, 201);
  assert.match((await call('POST', '/api/contrats', { employee_id: K.id, kind: 'avenant', data: { avenant_type: 'cdi_transfo', date_effet: '2026-09-01' } })).data.error, /Seul un CDD/);
});
