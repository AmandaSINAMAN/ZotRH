'use strict';
process.env.ZOTRH_DATA_KEY = '8'.repeat(64);
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
process.env.ZOTRH_VAULT = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-mut-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const M = require('../src/lib/mutuelle');

test('cas de dispense : contrôles selon le contrat et la cotisation', () => {
  const c = { mutuelle_cents: 6000, mutuelle_employer_pct: 50 };
  const cdd = { contract_type: 'CDD', start_date: '2026-12-01', end_date: '2027-05-31', weekly_hours: 35, base_salary_cents: 180000 };
  assert.equal(M.checkCase('cdd_court', cdd, c, {}), null);
  assert.match(M.checkCase('cdd_court', { ...cdd, end_date: '2027-12-31' }, c, {}), /12 mois ou plus/);
  assert.match(M.checkCase('cdd_court', { ...cdd, contract_type: 'CDI', end_date: null }, c, {}), /CDD/);
  assert.match(M.checkCase('cdd_court', cdd, c, { dispenses_acte: ['cdd_long'] }), /acte de mise en place/);
  assert.match(M.checkCase('cdd_3mois', cdd, c, {}), /3 mois/);
  // Temps partiel : 30 € de part salariale contre 10 % de 250 € = 25 € → dispense possible
  const tp = { contract_type: 'CDI', weekly_hours: 5, base_salary_cents: 25000 };
  assert.equal(M.checkCase('temps_partiel', tp, c, {}), null);
  assert.match(M.checkCase('temps_partiel', { ...tp, base_salary_cents: 100000 }, c, {}), /inférieure à 10 %/);
  assert.equal(M.checkCase('css', { contract_type: 'CDI' }, c, {}), null);
});

test('mutuelle : fiche, dispense avec justificatif, signature, transmission, changement d\'avis', async (t) => {
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-01T09:00:00+04:00') }).listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, type) => {
    const raw = Buffer.isBuffer(b);
    const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : raw ? b : JSON.stringify(b) });
    const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, data: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  }; };
  const admin = client(), lea = client();
  await admin('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'A', lastName: 'B', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await admin('PUT', '/api/paie/settings', { mutuelle_euros: 60, mutuelle_employer_pct: 50 });
  const L = (await admin('POST', '/api/employees', { first_name: 'Léa', last_name: 'Hoarau', start_date: '2026-11-23', contract_type: 'CDD', end_date: '2027-03-31', cdd_reason: 'Accroissement temporaire d\'activité' })).data;
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'lea@d.re', password: 'Zt-essai-2026!' });
  let r = await admin('PUT', '/api/mutuelle/settings', { organisme: 'Mutuelle Fictive', contrat: 'C-001', garanties: 'Hospitalisation 100 %', formulas: [{ label: 'Salarié seul' }, { label: 'Famille', cost: '+25 € par mois à votre charge' }], site_url: 'http://x' });
  assert.equal(r.status, 400, 'https obligatoire');
  r = await admin('PUT', '/api/mutuelle/settings', { organisme: 'Mutuelle Fictive', contrat: 'C-001', garanties: 'Hospitalisation 100 %', formulas: [{ label: 'Salarié seul' }, { label: 'Famille', cost: '+25 € par mois à votre charge' }],
    options: [{ label: 'Option Plus', cost: '12 €' }], champs: ['nir', 'adresse', 'situation'], regime_start: '2026-08-01', regles: 'Changement au 1er janvier, demande avant le 31 octobre.',
    pieces: [{ label: "Pièce d'identité", when: 'toujours' }, { label: 'Livret de famille', when: 'enfants' }, { label: 'Mandat SEPA', when: 'option' }] });
  assert.equal(r.status, 200);
  const notice = await PDFDocument.create(); notice.addPage();
  assert.equal((await admin('PUT', '/api/mutuelle/notice?title=Notice%202027', Buffer.from(await notice.save()), 'application/pdf')).status, 201);
  await lea('POST', '/api/login', { email: 'lea@d.re', password: 'Zt-essai-2026!' });

  let m = (await lea('GET', '/api/mutuelle')).data;
  assert.equal(m.info.organisme, 'Mutuelle Fictive');
  assert.equal(m.info.employee_share_cents, 3000);
  assert.equal(m.info.notice.title, 'Notice 2027');
  assert.equal(m.default_effective, '2026-11-23', 'embauche récente : affiliation dès l\'embauche');
  assert.equal(m.cases.find((c) => c.key === 'cdd_court').unavailable, null);
  assert.ok(m.cases.find((c) => c.key === 'cdd_long').unavailable);
  assert.match(m.cases.find((c) => c.key === 'evin').unavailable, /présents avant la mise en place/);
  assert.equal(m.prefill.email, 'lea@d.re');
  assert.equal((await lea('GET', '/api/mutuelle/notice')).status, 200);

  // Dispense « couvert par la mutuelle du conjoint » : justificatif obligatoire
  r = await lea('POST', '/api/mutuelle/requests', { kind: 'dispense', dispense_case: 'autre_collectif', organisme_autre: 'Mutuelle du conjoint' });
  assert.equal(r.status, 201); assert.equal(r.data.needs_proof, true);
  const id = r.data.id;
  assert.match((await lea('POST', `/api/mutuelle/requests/${id}/sign`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' })).data.error, /justificatif/);
  assert.equal((await lea('PUT', `/api/mutuelle/requests/${id}/proof`, Buffer.from('pas une image'), 'image/png')).status, 400);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  assert.equal((await lea('PUT', `/api/mutuelle/requests/${id}/proof`, png, 'image/png')).status, 200, 'photo convertie en PDF');
  assert.equal((await lea('POST', `/api/mutuelle/requests/${id}/sign`, { password: 'mauvais', consent: true, mention: 'Lu et approuvé' })).status, 401);
  r = await lea('POST', `/api/mutuelle/requests/${id}/sign`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' });
  assert.equal(r.status, 200);
  const docs = (await lea('GET', '/api/documents')).data;
  assert.deepEqual(docs.map((d) => d.title).sort(), ['Demande de dispense de mutuelle', 'Justificatif de dispense de mutuelle']);
  assert.ok(docs.find((d) => d.title.startsWith('Demande')).action_done_at, 'signée');
  const pdf = (await lea('GET', `/api/documents/${r.data.document_id}/file`)).data;
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(db.prepare('SELECT mutuelle FROM employees WHERE id = ?').get(L.id).mutuelle, 'dispense');

  // Côté RH : notification, dossier à transmettre, rappel du renouvellement annuel
  assert.equal((await admin('GET', '/api/mutuelle/count')).data.to_transmit, 1);
  let a = (await admin('GET', '/api/mutuelle/admin')).data;
  assert.equal(a.to_transmit[0].organisme_autre, 'Mutuelle du conjoint');
  const row = a.rows.find((x) => x.id === L.id);
  assert.equal(row.request.valid_until, '2027-12-01');
  assert.equal((await lea('GET', '/api/mutuelle/admin')).status, 403);
  assert.equal((await admin('POST', `/api/mutuelle/requests/${id}/transmitted`)).status, 200);
  assert.equal((await admin('GET', '/api/mutuelle/count')).data.to_transmit, 0);

  // Changement d'avis : adhésion avec la formule famille et un enfant
  const aff = { kind: 'affiliation', formula: 'Famille', option: 'Option Plus', beneficiaries: [{ relation: 'enfant', first_name: 'Noa', last_name: 'Hoarau', birth_date: '2019-04-02' }],
    infos: { nir: '2 95 01 97 411 001', adresse: '3 rue Fictive', cp: '97400', ville: 'Saint-Denis', situation: 'Célibataire' } };
  assert.match((await lea('POST', '/api/mutuelle/requests', { ...aff, infos: { ...aff.infos, nir: '' } })).data.error, /sécurité sociale/);
  assert.match((await lea('POST', '/api/mutuelle/requests', { ...aff, option: 'Inconnue' })).data.error, /Option inconnue/);
  r = await lea('POST', '/api/mutuelle/requests', aff);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.deepEqual(r.data.pieces.map((p) => [p.label, p.required]), [["Pièce d'identité", true], ['Livret de famille', true], ['Mandat SEPA', true]]);
  assert.equal((await lea('PUT', `/api/mutuelle/requests/${r.data.id}/pieces/0`, png, 'image/png')).status, 200);
  const signed = await lea('POST', `/api/mutuelle/requests/${r.data.id}/sign`, { password: 'Zt-essai-2026!', consent: true, mention: 'Lu et approuvé' });
  assert.equal(signed.status, 200);
  assert.deepEqual(signed.data.missing, ['Livret de famille', 'Mandat SEPA'], 'pièces manquantes signalées sans bloquer');
  const dossier = await admin('GET', `/api/mutuelle/requests/${r.data.id}/dossier.pdf`);
  const merged = await PDFDocument.load(dossier.data);
  assert.ok(merged.getPageCount() >= 2, 'demande + pièce réunies');
  // Attestation d'affiliation et lettre de résiliation de la mutuelle personnelle
  assert.equal((await lea('POST', '/api/mutuelle/attestation')).status, 200);
  assert.equal((await lea('POST', '/api/mutuelle/resiliation', { organisme: 'Ancienne Mutuelle', contrat: 'X1', motif: 'collective', date_effet: '2026-12-01' })).status, 200);
  const titles = (await lea('GET', '/api/documents')).data.map((x) => x.title);
  assert.ok(titles.includes("Attestation d'affiliation à la mutuelle d'entreprise") && titles.includes('Lettre de résiliation de ma mutuelle personnelle'));
  assert.equal(db.prepare('SELECT mutuelle FROM employees WHERE id = ?').get(L.id).mutuelle, 'adherent');
  a = (await admin('GET', '/api/mutuelle/admin')).data;
  assert.deepEqual(a.to_transmit[0].beneficiaries.map((b) => b.first_name), ['Noa']);
  const stored = db.prepare('SELECT details_enc FROM mutuelle_requests WHERE id = ?').get(r.data.id).details_enc;
  assert.ok(!stored.includes('Noa'), 'ayants droit chiffrés');
  assert.match((await lea('POST', '/api/mutuelle/requests', { kind: 'affiliation' })).data.error, /en cours|déjà affilié/);
  assert.match((await admin('GET', '/api/mutuelle/admin')).data.rows.find((x) => x.id === L.id).alerts.join(), /Pièces manquantes/);

  // Bibliothèque de documents : accusé de réception, document réservé à l'administrateur
  const doc = await PDFDocument.create(); doc.addPage();
  const pdfb = Buffer.from(await doc.save());
  const info = (await admin('POST', "/api/mutuelle/documents?type=information&title=Lettre%20d'information&ack=1", pdfb, 'application/pdf')).data;
  await admin('POST', '/api/mutuelle/documents?type=contrat&visible=0', pdfb, 'application/pdf');
  let m2 = (await lea('GET', '/api/mutuelle')).data;
  assert.deepEqual(m2.info.documents.map((x) => x.type), ['notice', 'information'], 'contrat non visible des salariés');
  assert.equal((await lea('POST', `/api/mutuelle/documents/${info.id}/ack`)).status, 200);
  m2 = (await lea('GET', '/api/mutuelle')).data;
  assert.ok(m2.info.documents.find((x) => x.id === info.id).acked_at);
  assert.equal((await lea('GET', `/api/mutuelle/documents/${info.id}/acks`)).status, 403);
  const ad = (await admin('GET', '/api/mutuelle/admin')).data;
  assert.equal(ad.documents.length, 3);
});
