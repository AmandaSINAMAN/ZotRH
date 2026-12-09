'use strict';
process.env.ZOTRH_DATA_KEY = 'd8'.repeat(32);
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

test('fin de contrat : jamais pris pour un bulletin, noms d\'origine gardés, corbeille', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-fc-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08' })).data;
  const up = (buf, filename) => call('POST', `/api/import/fichier?filename=${encodeURIComponent(filename)}&path=${encodeURIComponent(filename)}&employee_id=${L.id}`, buf, 'application/octet-stream');
  const doc = (id) => { const x = db.prepare('SELECT kind, period, title, original_name FROM documents WHERE id = ?').get(id); return x && { ...x }; };

  // Bulletin : intitulé « Paie mois année », nom d'origine du fichier conservé
  const slip = await pdf(['BULLETIN DE PAIE', 'Période du 01/11/2026 au 30/11/2026', 'Madame Lina TESTA', 'Net à payer 1 600,00']);
  let r = (await up(slip, 'paie novembre 2026 TESTA.pdf')).data;
  assert.equal(r.stored, true);
  assert.deepEqual(doc(r.document_id), { kind: 'bulletin', period: '2026-11', title: 'Paie novembre 2026', original_name: 'paie novembre 2026 TESTA.pdf' });
  const slipId = r.document_id;

  // Reçu pour solde de tout compte dont le nom contient « paie » : document de fin de contrat, titre d'origine
  const stc = await pdf(['RECU POUR SOLDE DE TOUT COMPTE', 'Madame Lina TESTA', 'Fait le 30/11/2026']);
  r = (await up(stc, 'Paie novembre 2026 - Recu pour solde de tout compte.pdf')).data;
  assert.equal(r.stored, true);
  assert.equal(doc(r.document_id).kind, 'fin_contrat');
  assert.equal(doc(r.document_id).title, 'Paie novembre 2026 - Recu pour solde de tout compte');

  // Ancien classement fautif : attestation France Travail rangée en bulletin et renommée → réparée par la vérification
  const ft = await pdf(['ATTESTATION EMPLOYEUR DESTINEE A FRANCE TRAVAIL', 'Madame Lina TESTA']);
  r = (await up(ft, 'Attestation France Travail TESTA.pdf')).data;
  const ftId = r.document_id;
  db.prepare("UPDATE documents SET kind = 'bulletin', period = '2026-11', title = 'Paie novembre 2026', original_name = 'Paie novembre 2026.pdf' WHERE id = ?").run(ftId);
  const before = (await call('GET', '/api/import/bulletins/verifier')).data;
  const dup = before.duplicates.find((x) => x.period === '2026-11');
  assert.equal(dup.files.length, 2); // les deux exemplaires sont listés, pour les ouvrir avant toute décision
  const rep = (await call('POST', '/api/documents/verification')).data;
  assert.equal(rep.fixed.fin_contrat, 1);
  assert.deepEqual(doc(ftId), { kind: 'fin_contrat', period: null, title: 'Attestation France Travail TESTA', original_name: 'Attestation France Travail TESTA.pdf' });
  assert.equal(rep.left.duplicates.length, 0);
  assert.equal(doc(slipId).original_name, 'paie novembre 2026 TESTA.pdf');

  // Corbeille : un document retiré se remet à l'identique
  assert.equal((await call('DELETE', `/api/documents/${ftId}`)).data.trash, true);
  assert.equal(doc(ftId), undefined);
  const tr = (await call('GET', '/api/documents-corbeille')).data;
  assert.equal(tr.items.length, 1); assert.equal(tr.items[0].employee, 'Lina Testa');
  r = (await call('POST', `/api/documents-corbeille/${tr.items[0].id}/remettre`)).data;
  assert.equal(r.ok, true);
  assert.equal(doc(r.id).title, 'Attestation France Travail TESTA');
  assert.equal((await fetch(`${base}/api/documents/${r.id}/file`, { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await call('GET', '/api/documents-corbeille')).data.items.length, 0);
});

test('recommencer à zéro : tout est vidé (coffres, corbeille, documents de l\'entreprise, compte rendu)', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-fz-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const L = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08' })).data;
  const up = (name, p, extra = '') => call('POST', `/api/import/fichier?filename=${encodeURIComponent(name)}&path=${encodeURIComponent(p)}${extra}`, Buffer.from(`%PDF-1.4\n%${p}\n`), 'application/octet-stream');
  const a = (await up('Contrat CDI.pdf', 'Lina Testa/Contrat CDI.pdf')).data; assert.equal(a.stored, true);
  await up('Avenant.pdf', 'Lina Testa/Avenant.pdf');
  await up('Livret.pdf', 'X/Livret.pdf', '&company_folder=Livret');
  await call('DELETE', `/api/documents/${a.document_id}`);
  await call('POST', '/api/documents/verification');
  const r = (await call('POST', '/api/import/documents/supprimer', { scope: 'tous', confirm: 'SUPPRIMER', entreprise: true })).data;
  assert.equal(r.remaining, 0); assert.equal(r.company_docs, 1);
  for (const tb of ['documents', 'document_trash', 'company_docs', 'import_log', 'repair_reports']) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${tb}`).get().n, 0, tb);
  assert.ok(L.id);
});

test('renommer les bulletins : dossiers de paie du Drive, fin de contrat jamais renommée, mois manquant à compléter', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-rn-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08' });
  const up = async (p) => (await call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}`, Buffer.from(`%PDF-1.4\n%${p}\n`), 'application/octet-stream')).data;
  const doc = (id) => ({ ...db.prepare('SELECT kind, period, title, original_name FROM documents WHERE id = ?').get(id) });
  // Scans sans texte dans « Salaires 2026 » : restés en « autre » à l'import
  const a = await up('Lina Testa/Salaires 2026/Mars 2026 - Lina Testa.pdf');
  const b = await up('Lina Testa/Salaires 2026/Lina Testa scan.pdf');
  const c = await up('Lina Testa/Salaires 2026/Mars 2026 - Solde de tout compte.pdf');
  const r = (await call('POST', '/api/import/bulletins/renommer')).data;
  assert.deepEqual(doc(a.document_id), { kind: 'bulletin', period: '2026-03', title: 'Paie mars 2026', original_name: 'Mars 2026 - Lina Testa.pdf' });
  assert.equal(doc(c.document_id).kind, 'fin_contrat');
  assert.equal(doc(c.document_id).title, 'Mars 2026 - Solde de tout compte');
  assert.equal(doc(b.document_id).kind, 'autre'); // rien ne dit que c'est un bulletin : pas touché
  assert.equal(r.renamed, 1);
  // Bulletin sans mois lisible : rendu avec son identifiant, complété à la main
  db.prepare("UPDATE documents SET kind = 'bulletin' WHERE id = ?").run(b.document_id);
  const r2 = (await call('POST', '/api/import/bulletins/renommer')).data;
  assert.equal(r2.missing[0].id, b.document_id);
  await call('PUT', `/api/documents/${b.document_id}/titre`, { title: 'Paie avril 2026', period: '2026-04', kind: 'bulletin' });
  assert.equal(doc(b.document_id).title, 'Paie avril 2026');
});
