'use strict';
process.env.ZOTRH_DATA_KEY = 'b3'.repeat(32);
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

test('bulletins : le contenu fait foi (salarié, mois), vérification et correction, matricule enregistré', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-bc-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, filename, p, extra = '') => call('POST', `/api/import/fichier?filename=${encodeURIComponent(filename)}&path=${encodeURIComponent(p)}${extra}`, buf, 'application/octet-stream');
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2024-01-08' })).data;
  const K = (await call('POST', '/api/employees', { first_name: 'Kévin', last_name: 'Essai', start_date: '2025-03-03' })).data;
  const slipK = await pdf(['BULLETIN DE PAIE', 'Période du 01/11/2026 au 30/11/2026', 'Matricule 000123', 'Monsieur Kévin ESSAI', 'Net à payer 1 500,00']);
  const slipL = await pdf(['BULLETIN DE PAIE', 'Période du 01/11/2026 au 30/11/2026', 'Matricule 000124', 'Madame Léa TESTA', 'Net à payer 1 600,00']);

  // Bulletin de Kévin trouvé dans le dossier de Léa : non rangé, signalé
  let r = (await up(slipK, 'paie octobre 2026.pdf', 'Dossiers/TESTA Léa/Paie/paie octobre 2026.pdf')).data;
  assert.equal(r.stored, false); assert.match(r.reason, /Bulletin de Kévin ESSAI/);
  // Bon dossier : rangé au mois écrit sur le bulletin (novembre), même si le fichier dit octobre ; matricule enregistré
  r = (await up(slipL, 'paie octobre 2026.pdf', 'Dossiers/TESTA Léa/Paie/paie octobre 2026.pdf')).data;
  assert.equal(r.stored, true);
  const docL = db.prepare('SELECT period, title FROM documents WHERE id = ?').get(r.document_id);
  assert.equal(docL.period, '2026-11'); assert.equal(docL.title, 'Paie novembre 2026');
  assert.equal(db.prepare('SELECT matricule FROM employees WHERE id = ?').get(L.id).matricule, '000124');

  // Rangé à la main chez la mauvaise personne, au mauvais mois (ancien classement) : la vérification le voit
  r = (await up(slipK, 'bulletin.pdf', 'bulletin.pdf', `&employee_id=${L.id}`)).data;
  assert.equal(r.stored, true);
  db.prepare("UPDATE documents SET period = '2026-10', title = 'Paie octobre 2026' WHERE id = ?").run(r.document_id);
  const chk = (await call('GET', '/api/import/bulletins/verifier')).data;
  assert.equal(chk.checked, 2);
  assert.equal(chk.problems.length, 1);
  assert.deepEqual(chk.problems[0].issues.map((i) => i.type).sort(), ['mois', 'salarie']);
  assert.ok(chk.missing.some((m) => m.period === '2026-11' && m.names.includes('Kévin ESSAI')));
  assert.equal(chk.matricules, 1);
  // Rien n'est modifié avant correction
  assert.equal(db.prepare('SELECT employee_id FROM documents WHERE id = ?').get(r.document_id).employee_id, L.id);
  const fix = (await call('POST', '/api/import/bulletins/verifier')).data;
  assert.equal(fix.fixed, 1); assert.equal(fix.matricules, 1); assert.equal(fix.missing.length, 0);
  const moved = db.prepare('SELECT employee_id, period, title FROM documents WHERE id = ?').get(r.document_id);
  assert.equal(moved.employee_id, K.id); assert.equal(moved.period, '2026-11'); assert.equal(moved.title, 'Paie novembre 2026');
  assert.equal(db.prepare('SELECT matricule FROM employees WHERE id = ?').get(K.id).matricule, '000123');
  assert.equal((await call('GET', '/api/import/bulletins/verifier')).data.problems.length, 0);
});

test('bulletins : mois lu dans « 03 - mars 26 », titres homogènes, fiche en double départagée', async () => {
  const { periodInName } = require('../src/routes/importer');
  assert.equal(periodInName('Bulletin de paie   03   mars 26   Léa TESTA'), '2026-03');
  assert.equal(periodInName('Facture 26 mars'), null);
  const { matchPage } = require('../src/lib/payslips');
  const emps = [{ id: 1, first_name: 'Léa', last_name: 'Testa', active: 1, hors_effectif: 0 }, { id: 2, first_name: 'Léa', last_name: 'Testa', active: 0, hors_effectif: 1 }];
  assert.equal(matchPage('Madame Léa TESTA', emps).employee_id, 1, 'la fiche en poste est retenue');
  assert.equal(matchPage('Madame Léa TESTA', emps.map((e) => ({ ...e, active: 1, hors_effectif: 0 }))).ambiguous, true);
});

test('fiche masquée (compte admin retiré) : ses bulletins reviennent sur la fiche en poste du même nom', async () => {
  const db = openDb(':memory:');
  let server = createApp(db).listen(0);
  let base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: b === undefined ? undefined : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'Léa', lastName: 'Testa', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const adminFiche = db.prepare('SELECT id FROM employees').get().id;
  const real = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'TESTA', start_date: '2024-01-08' })).data;
  db.prepare("INSERT INTO documents (company_id, employee_id, kind, period, title, storage_key, size_bytes, sha256) VALUES (1, ?, 'bulletin', '2026-11', 'Paie novembre 2026', 'k-nov', 10, 'x')").run(adminFiche);
  const r = await call('POST', `/api/employees/${adminFiche}/retirer-admin`);
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT employee_id FROM documents WHERE storage_key = 'k-nov'").get().employee_id, real.id, 'bulletin replacé sur la vraie fiche');
  server.close();
  // Cas déjà présent en base (avant cette correction) : replacé au démarrage
  db.prepare("UPDATE documents SET employee_id = ? WHERE storage_key = 'k-nov'").run(adminFiche);
  server = createApp(db).listen(0);
  assert.equal(db.prepare("SELECT employee_id FROM documents WHERE storage_key = 'k-nov'").get().employee_id, real.id, 'replacé au démarrage');
  server.close();
});
