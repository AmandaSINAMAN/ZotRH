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
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Camille', lastName: 'Admin', email: 'a@d.re', password: 'motdepasse123' });
  await admin('PUT', '/api/company', { apply_ccn: '1516' });
  const site = (await admin('POST', '/api/sites', { name: 'Ouest', lat: -21, lng: 55.3, address: '1 rue de l\'Ouest, Saint-Paul' })).data;
  const I = (await admin('POST', '/api/employees', { first_name: 'Inès', last_name: 'Grondin', start_date: '2027-01-04' })).data;
  await admin('POST', `/api/employees/${I.id}/account`, { email: 'ines@d.re', password: 'motdepasse123' });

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
  assert.equal((await ines('POST', '/api/login', { email: 'ines@d.re', password: 'motdepasse123' })).status, 200);
  assert.equal((await ines('GET', '/api/contrats')).status, 403);
  let list = (await admin('GET', '/api/contrats')).data;
  assert.match(list[0].alerts.join(), /au plus tard le 06\/01\/2027/);
  const prev = await admin('GET', `/api/contrats/${id}/preview.pdf`);
  assert.equal(prev.data.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await ines('GET', '/api/documents')).data.length, 0, 'projet invisible du salarié');

  assert.equal((await admin('POST', `/api/contrats/${id}/send`, { password: 'faux' })).status, 401);
  r = await admin('POST', `/api/contrats/${id}/send`, { password: 'motdepasse123' });
  assert.equal(r.status, 200);
  assert.equal((await admin('PUT', `/api/contrats/${id}`, { data })).status, 400, 'plus modifiable une fois envoyé');
  const docs = (await ines('GET', '/api/documents')).data;
  assert.equal(docs[0].title, 'Contrat de travail (CDD) - Inès Grondin');
  assert.equal(docs[0].action, 'sign');

  // Le salarié lit puis signe : la fiche est mise à jour à la date d'effet
  await ines('GET', `/api/documents/${r.data.document_id}/file`);
  NOW = new Date('2027-01-04T08:00:00+04:00');
  assert.equal((await ines('POST', `/api/documents/${r.data.document_id}/action`, { password: 'motdepasse123', consent: true })).status, 200);
  let e = db.prepare('SELECT * FROM employees WHERE id = ?').get(I.id);
  assert.deepEqual([e.contract_type, e.end_date, e.job_title, e.base_salary_cents, e.site_id], ['CDD', '2027-03-31', 'Chargée de relation apprenants', 195000, site.id]);
  assert.match(e.cdd_reason, /Accroissement/);
  list = (await admin('GET', '/api/contrats')).data;
  assert.equal(list[0].status, 'signed');

  // Avenant de renouvellement signé avant le terme, effet au 1er avril : appliqué seulement à cette date
  r = await admin('POST', '/api/contrats', { employee_id: I.id, kind: 'avenant', data: { avenant_type: 'renouvellement', date_effet: '2027-03-20', date_fin: '2027-06-30' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const av = await admin('POST', `/api/contrats/${r.data.id}/send`, { password: 'motdepasse123' });
  await ines('GET', `/api/documents/${av.data.document_id}/file`);
  NOW = new Date('2027-03-10T08:00:00+04:00');
  await ines('POST', `/api/documents/${av.data.document_id}/action`, { password: 'motdepasse123', consent: true });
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
