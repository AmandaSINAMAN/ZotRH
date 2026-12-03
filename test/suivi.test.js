'use strict';
process.env.ZOTRH_DATA_KEY = 'b'.repeat(64);
const test = require('node:test');
const assert = require('node:assert/strict');
const ExcelJS = require('exceljs');
const { PDFDocument } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { splitName, toDate } = require('../src/routes/importer');

test('lecture des noms et des dates du tableau', () => {
  assert.deepEqual(splitName('Léa HOARAU'), { first_name: 'Léa', last_name: 'HOARAU' });
  assert.deepEqual(splitName('PAYET Jean Kévin'), { first_name: 'Jean Kévin', last_name: 'PAYET' });
  assert.equal(toDate('CDD 9 mois\n31/08/2027'), '2027-08-31');
  assert.equal(toDate(new Date('2026-01-05T00:00:00Z')), '2026-01-05');
  assert.equal(toDate('CDI'), null);
});

test('suivi salarié : import Excel (fictif), dossier, formations, départ, Qualiopi, documents en lot', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-01T10:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type = 'application/json') => {
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type, Cookie: cookie }, body: b === undefined ? undefined : (type === 'application/json' ? JSON.stringify(b) : b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : await r.text() };
  };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Camille', lastName: 'Admin', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('PUT', '/api/company', { overtime_mode: 'rcc' });
  const nord = (await call('POST', '/api/sites', { name: 'Nord', lat: -20.9, lng: 55.5, siret: '12345678900011' })).data;
  assert.equal(nord.siret, '12345678900011');

  // Classeur fictif au format du tableau de suivi
  const wb = new ExcelJS.Workbook();
  const s1 = wb.addWorksheet('Salariés');
  s1.addRow(['Département', 'Intitulé de poste', 'Nom & Prénom', 'SIRET Affilié', "Date d'embauche", 'Fin de contrat', 'Date de naissance', 'Téléphone / Mail', 'Téléphone', 'Ordinateur', 'Heures supp', 'Medecine du travail', 'Mutuel entreprise', "Droit à l'image", 'Règlement intérieur', 'Fiche de Poste', 'DISCIPLINE ET SUIVI SALARIÉS', 'Type de contrat', 'Heures hebdomadaires', 'Pédagogie / Hors pédagogie']);
  s1.addRow(['Recrutement', 'Chargée de recrutement', 'Léa HOARAU', 12345678900011, new Date('2025-01-06'), 'CDI', new Date('1995-03-01'), '0692 00 00 01', 'Oui', 'PC portable n°12', 3.5, 'OK', 'OK', 'OK', 'OK R.2', 'V1.2', 'Point mensuel ok', 'CDI', 35, 'Hors pédagogie']);
  s1.addRow(['Pédagogie', 'Formateur', 'Kévin PAYET', 12345678900011, new Date('2026-09-01'), 'Apprenti\n31/08/2028', new Date('2004-05-02'), 'kevin@exemple.re', '', '', '', '', 'REFUS', 'REFUS', 'OK R.2', '', '', 'Apprentissage', 35, 'Pédagogie']);
  const s2 = wb.addWorksheet('Accès');
  s2.addRow(['Département', 'Intitulé de poste', 'Nom & Prénom', 'CRM DISCIPLINA', 'Digiforma']);
  s2.addRow(['Recrutement', 'Chargée de recrutement', 'Léa HOARAU', 'Oui', 'Non']);
  const s3 = wb.addWorksheet('Actions de compétences');
  s3.addRow(['Département', 'Intitulé de poste', 'Nom & Prénom', 'SST initial', 'Qualiopi']);
  s3.addRow(['Recrutement', 'Chargée de recrutement', 'Léa HOARAU', 'OK le 19 et 20/08/2025', '']);
  const s4 = wb.addWorksheet('Départs');
  s4.addRow(["Date d'effet de Rupture", 'Motif', 'Rôle / Secteur', 'Nom & Prénom', 'Commentaires']);
  s4.addRow([new Date('2026-06-30'), 'Fin de contrat', 'Gestion - Nord', 'Inès GRONDIN', 'Matériel remis']);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());

  let r = await call('POST', '/api/import/suivi', buf, 'application/octet-stream');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.summary.create, 3);
  r = await call('POST', `/api/import/suivi/${r.data.token}/apply`);
  assert.equal(r.data.created, 3);
  const list = (await call('GET', '/api/suivi?all=1')).data;
  const lea = list.rows.find((x) => x.last_name === 'HOARAU');
  assert.equal(lea.pole, 'hors_pedagogie');
  assert.equal(lea.equipment, 2, 'ordinateur + téléphone');
  assert.equal(lea.access, 1);
  assert.ok(list.tools.includes('CRM DISCIPLINA'), JSON.stringify(list.tools));
  const kevin = list.rows.find((x) => x.last_name === 'PAYET');
  assert.equal(kevin.contract_type, 'APPRENTISSAGE');
  assert.equal(kevin.end_date, '2028-08-31');
  assert.equal((await call('GET', `/api/rcc?employee_id=${lea.id}`)).data.balance_minutes, 210, 'heures sup reprises dans le compteur');

  // Dossier : SST du 20/08/2025 valable 24 mois, entretien professionnel dû 2 ans après l'embauche
  let d = (await call('GET', `/api/suivi/${lea.id}`)).data;
  const sst = d.records.find((x) => x.kind === 'training' && x.category === 'sst');
  assert.equal(sst.date, '2025-08-20'); assert.equal(sst.due, '2027-08-20');
  assert.equal(d.employee.site_siret, '12345678900011');
  assert.equal(d.checklist.items.medecine, 'ok');
  assert.equal(d.checklist.items.mutuelle, 'ok');
  assert.equal(d.interview.next, '2027-01-06');
  r = await call('POST', `/api/suivi/${lea.id}/records`, { kind: 'interview', category: 'professionnel', title: 'Entretien professionnel 2026', date: '2026-11-20' });
  assert.equal(r.status, 201);
  d = (await call('GET', `/api/suivi/${lea.id}`)).data;
  assert.equal(d.interview.next, '2028-11-20');
  // Départ : matériel à restituer, accès à fermer, documents de fin de contrat
  r = await call('POST', `/api/suivi/${lea.id}/depart`, { exit_date: '2026-11-30', exit_reason: 'Démission' });
  assert.equal(r.status, 200);
  const dep = (await call('GET', '/api/departs')).data;
  const ld = dep.rows.find((x) => x.id === lea.id);
  assert.equal(ld.to_return.length, 2); assert.deepEqual(ld.to_close, ['CRM DISCIPLINA']); assert.equal(ld.docs_todo.length, 3);
  assert.equal(dep.summary.by_reason['Fin de contrat'], 1, 'départ repris du tableau');
  // Synthèse Qualiopi et export
  const qd = (await call('GET', '/api/qualiopi')).data;
  assert.ok(qd.headcount >= 1);
  assert.equal(qd.trainers.count, 1);
  const csv = await call('GET', '/api/qualiopi?format=csv');
  assert.match(csv.data, /Registre|Salarié;Service/);
  // Document en lot rapproché par le nom du fichier
  const pdf = await PDFDocument.create(); pdf.addPage();
  const pbuf = Buffer.from(await pdf.save());
  r = await call('POST', `/api/import/document?filename=${encodeURIComponent('Contrat_apprentissage_PAYET_Kevin.pdf')}`, pbuf, 'application/pdf');
  assert.equal(r.status, 201); assert.equal(r.data.kind, 'contrat'); assert.equal(r.data.method, 'nom et prénom');
  r = await call('POST', `/api/import/document?filename=${encodeURIComponent('scan_0042.pdf')}`, pbuf, 'application/pdf');
  assert.equal(r.data.stored, false);
  // Ré-import du même classeur : pas de doublon
  r = await call('POST', '/api/import/suivi', buf, 'application/octet-stream');
  r = await call('POST', `/api/import/suivi/${r.data.token}/apply`);
  assert.equal(r.data.created, 0); assert.equal(r.data.records, 0);
});
