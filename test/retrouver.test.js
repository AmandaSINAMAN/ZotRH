'use strict';
process.env.ZOTRH_DATA_KEY = 'c4'.repeat(32);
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

test('retrouver un document : fiche masquée comprise, journal, déplacement vers la bonne fiche', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-rt-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2024-01-08' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Essai', start_date: '2025-03-03' })).data;
  const slip = await pdf(['BULLETIN DE PAIE', 'Période du 01/11/2026 au 30/11/2026', 'Madame Léa TESTA', 'Net à payer 1 600,00']);
  const r = (await call('POST', `/api/import/fichier?filename=${encodeURIComponent('Novembre 2026 - Léa TESTA.pdf')}&path=${encodeURIComponent('PAIE/Novembre 2026 - Léa TESTA.pdf')}&employee_id=${B.id}`, slip, 'application/octet-stream')).data;
  assert.equal(r.stored, true);
  // La fiche où il a été rangé est ensuite masquée
  db.prepare('UPDATE employees SET hors_effectif = 1, active = 0 WHERE id = ?').run(B.id);

  assert.equal((await call('GET', '/api/documents/retrouver?q=')).status, 400);
  let f = (await call('GET', '/api/documents/retrouver?q=' + encodeURIComponent('lea novembre 2026'))).data;
  assert.equal(f.documents.length, 1);
  assert.equal(f.documents[0].id, r.document_id);
  assert.equal(f.documents[0].hidden, true);
  assert.equal(f.journal.length, 1); assert.equal(f.journal[0].still_there, true);
  // Par le mois en chiffres ou le nom de la fiche où il est rangé
  assert.equal((await call('GET', '/api/documents/retrouver?q=11/2026')).data.documents.length, 1);
  assert.equal((await call('GET', '/api/documents/retrouver?q=essai')).data.documents.length, 1);

  assert.equal((await call('PUT', `/api/documents/${r.document_id}/salarie`, { employee_id: 999 })).status, 400);
  assert.equal((await call('PUT', `/api/documents/${r.document_id}/salarie`, { employee_id: A.id })).status, 200);
  assert.equal(db.prepare('SELECT employee_id FROM documents WHERE id = ?').get(r.document_id).employee_id, A.id);
  f = (await call('GET', '/api/documents/retrouver?q=testa')).data;
  assert.equal(f.documents[0].hidden, false);

  // Vérification complète : bulletin rangé chez la mauvaise personne et au mauvais mois, corrigé ; compte rendu conservé
  const slipB = await pdf(['BULLETIN DE PAIE', 'Congés acquis du 01/06/2025 au 31/05/2026', 'Période du 01/11/2026 au 30/11/2026', 'Monsieur Kévin ESSAI', 'Net à payer 1 500,00']);
  db.prepare('UPDATE employees SET hors_effectif = 0, active = 1 WHERE id = ?').run(B.id);
  const r2 = (await call('POST', `/api/import/fichier?filename=x.pdf&path=x.pdf&employee_id=${A.id}`, slipB, 'application/octet-stream')).data;
  assert.equal(r2.stored, true);
  assert.equal(db.prepare('SELECT period FROM documents WHERE id = ?').get(r2.document_id).period, '2026-11');
  db.prepare("UPDATE documents SET period = '2026-05', title = 'Paie mai 2026' WHERE id = ?").run(r2.document_id);
  assert.equal((await call('GET', '/api/documents/verification')).data.report, null);
  const rep = (await call('POST', '/api/documents/verification')).data;
  assert.equal(rep.fixed.bulletins, 1);
  const d2 = db.prepare('SELECT employee_id, period, title FROM documents WHERE id = ?').get(r2.document_id);
  assert.equal(d2.employee_id, B.id); assert.equal(d2.period, '2026-11'); assert.equal(d2.title, 'Paie novembre 2026');
  const again = (await call('GET', '/api/documents/verification')).data;
  assert.equal(again.report.fixed.bulletins, 1); assert.ok(again.report.checked >= 2);
  // Rien d'autre à corriger au second passage
  assert.equal((await call('POST', '/api/documents/verification')).data.fixed.bulletins, 0);

  // Bulletin importé depuis un dossier « PAIE » : rangé dans « Bulletins de paie », pas dans un dossier « PAIE »
  const slipC = await pdf(['BULLETIN DE PAIE', 'Période du 01/10/2026 au 31/10/2026', 'Madame Léa TESTA', 'Net à payer 1 600,00']);
  const r3 = (await call('POST', `/api/import/fichier?filename=o.pdf&path=${encodeURIComponent('Dossiers/TESTA Léa/PAIE/o.pdf')}`, slipC, 'application/octet-stream')).data;
  assert.equal(r3.stored, true);
  assert.equal(db.prepare('SELECT folder FROM documents WHERE id = ?').get(r3.document_id).folder, null);
  // Ancien classement : reclassé par la vérification ; un dossier choisi à la main pour un autre bulletin reste
  db.prepare("UPDATE documents SET folder = 'PAIE' WHERE id = ?").run(r3.document_id);
  db.prepare("UPDATE documents SET folder = 'Dossier spécial', imported = 0 WHERE id = ?").run(r2.document_id);
  const rep2 = (await call('POST', '/api/documents/verification')).data;
  assert.equal(rep2.fixed.refiled, 1);
  assert.equal(db.prepare('SELECT folder FROM documents WHERE id = ?').get(r3.document_id).folder, null);
  assert.equal(db.prepare('SELECT folder FROM documents WHERE id = ?').get(r2.document_id).folder, 'Dossier spécial');

  // Contrôle à l'import : fichier au nom d'un collègue dans le dossier d'un autre salarié → non rangé
  const other = await pdf(['ATTESTATION', 'Monsieur Kévin ESSAI']);
  const r4 = (await call('POST', `/api/import/fichier?filename=${encodeURIComponent('Attestation Kévin ESSAI.pdf')}&path=${encodeURIComponent('Dossiers/TESTA Léa/Attestation Kévin ESSAI.pdf')}`, other, 'application/octet-stream')).data;
  assert.equal(r4.stored, false); assert.match(r4.reason, /Kévin ESSAI/);
  // Dossier d'origine « CONTRATS » pour un contrat importé : rangé dans le dossier prévu pour les contrats
  const ctr = await pdf(['CONTRAT DE TRAVAIL', 'Madame Léa TESTA']);
  const r5 = (await call('POST', `/api/import/fichier?filename=c.pdf&path=${encodeURIComponent('Dossiers/TESTA Léa/CONTRATS/contrat cdi.pdf')}`, ctr, 'application/octet-stream')).data;
  assert.equal(r5.stored, true);
  assert.equal(db.prepare('SELECT folder FROM documents WHERE id = ?').get(r5.document_id).folder, null);
});
