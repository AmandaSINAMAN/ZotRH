'use strict';
process.env.ZOTRH_DATA_KEY = 'e4'.repeat(32);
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

test('rangement : dossiers de salariés (archives, sites), personne sans fiche, documents de l\'admin', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-rg-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const mk = async (first, last) => (await call('POST', '/api/employees', { first_name: first, last_name: last, start_date: '2025-01-06', contract_type: 'CDI' })).data;
  const L = await mk('Lina', 'Testa'), P = await mk('Paul', 'Exemplo');
  const imp = async (lines, p) => (await call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}`, await pdf(lines), 'application/octet-stream')).data;
  const docOwner = (id) => db.prepare('SELECT employee_id FROM documents WHERE id = ?').get(id)?.employee_id;

  // 1. Dossier d'une ancienne salariée sans fiche : le nom de sa tutrice écrit dedans ne la range pas chez la tutrice
  let r = await imp(['ATTESTATION DE STAGE', 'Stagiaire : Rosaline BERTOLIANO', 'Tutrice : Lina TESTA'], 'Archive/Rosaline BERTOLIANO/attestation de stage.pdf');
  assert.equal(r.stored, false, 'jamais chez Lina');
  assert.equal(r.person, 'Rosaline BERTOLIANO');
  // 2. Dossier d'un site (« DEMO Nord ») sans personne reconnue : à attribuer, jamais dans les documents de l'entreprise
  r = await imp(['Document sans nom'], 'DEMO Nord/scan 0042.pdf');
  assert.equal(r.stored, false);
  assert.ok(!r.company);
  r = await imp(['Document sans nom'], 'Archive/scan 0043.pdf');
  assert.ok(!r.company);
  // 3. Véhicules : documents de l'admin, réservés aux administrateurs
  r = await imp(['CERTIFICAT D IMMATRICULATION', 'AB-123-CD'], 'DEMO/VEHICULES/AB - 123 - CD/carte grise.pdf');
  assert.equal(r.company, true);
  assert.equal(r.visibility, 'admin');
  // 4. Un fichier du dossier d'un salarié reste chez lui même si un sous-dossier ressemble à un nom
  r = await imp(['Compte rendu de visite'], 'DEMO Sud/Paul EXEMPLO/Visite Annuelle/compte rendu.pdf');
  assert.equal(r.employee_id, P.id);

  // Situation d'avant la correction : documents chez la mauvaise personne
  const a = await imp(['Avenant au contrat'], 'Archive/Paul EXEMPLO/avenant.pdf');
  assert.equal(a.employee_id, P.id);
  db.prepare('UPDATE documents SET employee_id = ? WHERE id = ?').run(L.id, a.document_id); // le document de Paul chez Lina
  const o = await imp(['Fiche de renseignements'], 'Lina TESTA/fiche renseignements.pdf');
  db.prepare("UPDATE import_log SET path = 'Archive/Nina ZORKAL/fiche renseignements.pdf' WHERE document_id = ?").run(o.document_id); // en réalité dans le dossier d'une personne sans fiche
  // …et des documents de salariés rangés dans les documents de l'entreprise
  const ins = db.prepare("INSERT INTO company_docs (company_id, folder, title, ext, storage_key, size_bytes, sha256, uploaded_by) SELECT 1, ?, ?, 'pdf', storage_key, 1000, sha256 || ?, NULL FROM documents WHERE id = ?");
  const cp = (await imp(['Mutuelle'], 'Paul EXEMPLO/mutuelle.pdf')).document_id;
  ins.run('Archive/Paul EXEMPLO', 'mutuelle', 'x', cp); db.prepare('DELETE FROM documents WHERE id = ?').run(cp);
  const cz = (await imp(['Diplome'], 'Lina TESTA/diplome.pdf')).document_id;
  ins.run('Archive/Nina ZORKAL', 'diplome', 'y', cz); db.prepare('DELETE FROM documents WHERE id = ?').run(cz);

  const rep = (await call('POST', '/api/documents/verification')).data;
  assert.equal(docOwner(a.document_id), P.id, 'remis chez Paul (dossier du Drive à son nom)');
  assert.equal(rep.fixed.wrong_person, 1);
  assert.deepEqual(rep.left.other_person.map((g) => [g.folder, g.first, g.last, g.docs.map((x) => x.id)]), [['Nina ZORKAL', 'Nina', 'ZORKAL', [o.document_id]]]);
  assert.equal(rep.fixed.staff_back, 1, 'document de Paul sorti des documents de l\'entreprise');
  assert.ok(db.prepare("SELECT 1 FROM documents WHERE employee_id = ? AND title = 'mutuelle'").get(P.id));
  assert.equal(rep.left.staff_in_company.length, 1);
  const left = rep.left.staff_in_company[0];
  assert.deepEqual([left.first, left.last], ['Nina', 'ZORKAL']);
  // En un clic : fiche créée (ancienne salariée) et documents rangés
  await call('POST', '/api/documents/creer-fiche-et-ranger', { first_name: 'Nina', last_name: 'ZORKAL', statut: 'ancien', document_ids: [o.document_id] });
  const N = db.prepare("SELECT * FROM employees WHERE last_name = 'ZORKAL'").get();
  assert.equal(N.active, 0);
  assert.equal(docOwner(o.document_id), N.id);
  assert.equal((await call('POST', '/api/docs-entreprise/vers-salarie', { ids: [left.id], first_name: 'Nina', last_name: 'ZORKAL' })).data.employee_id, N.id, 'fiche existante reprise');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM company_docs WHERE id = ?').get(left.id).n, 0);
  // Une seconde vérification ne défait rien
  const rep2 = (await call('POST', '/api/documents/verification')).data;
  assert.equal(rep2.fixed.wrong_person, 0);
  assert.equal(rep2.left.other_person.length, 0);
  assert.equal(docOwner(o.document_id), N.id);
});

test('un document déplacé vers les documents de l\'entreprise n\'est pas « importé puis retiré »', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-rg2-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const G = (await call('POST', '/api/employees', { first_name: 'Marc', last_name: 'Zorbane', start_date: '2020-01-06', contract_type: 'CDI', job_title: 'Gérant' })).data;
  // Fiche de poste signée par le gérant, rangée chez lui par l'ancien import : déplacée dans les documents de l'entreprise
  const r = (await call('POST', `/api/import/fichier?filename=${encodeURIComponent('fiche de poste coordination.pdf')}&path=${encodeURIComponent('DEMO/Fiches/fiche de poste coordination.pdf')}&employee_id=${G.id}`, await pdf(['FICHE DE POSTE', 'Signature : Marc ZORBANE']), 'application/octet-stream')).data;
  db.prepare("DELETE FROM audit_log WHERE action = 'import.fichier'").run(); // import d'avant (salarié non choisi à la main)
  const rep = (await call('POST', '/api/documents/verification')).data;
  assert.equal(rep.fixed.signer, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents WHERE id = ?').get(r.document_id).n, 0);
  assert.equal(rep.left.lost.length, 0, 'pas « importé puis retiré » : il est dans les documents de l\'entreprise');
});
