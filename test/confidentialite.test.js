'use strict';
process.env.ZOTRH_DATA_KEY = 'c7'.repeat(32);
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

test('confidentialité : chaque salarié ne voit que ses documents, jamais ceux des autres ni ceux de l\'administration', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-conf-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = () => { let cookie = ''; return async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; const txt = await r.text(); let data; try { data = JSON.parse(txt); } catch { data = txt; } return { status: r.status, data }; }; };
  const admin = client(), lina = client(), paul = client(), chef = client();
  await admin('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const mk = async (first, last) => (await admin('POST', '/api/employees', { first_name: first, last_name: last, start_date: '2025-01-06', contract_type: 'CDI' })).data;
  const L = await mk('Lina', 'Testa'), P = await mk('Paul', 'Exemplo'), M = await mk('Marc', 'Zorbane');
  await admin('POST', `/api/employees/${L.id}/account`, { email: 'l@d.re', password: 'motdepasse-l1', role: 'employee' });
  await admin('POST', `/api/employees/${P.id}/account`, { email: 'p@d.re', password: 'motdepasse-p1', role: 'employee' });
  await admin('POST', `/api/employees/${M.id}/account`, { email: 'm@d.re', password: 'motdepasse-m1', role: 'manager' });
  await lina('POST', '/api/login', { email: 'l@d.re', password: 'motdepasse-l1' });
  await paul('POST', '/api/login', { email: 'p@d.re', password: 'motdepasse-p1' });
  await chef('POST', '/api/login', { email: 'm@d.re', password: 'motdepasse-m1' });

  // Import : chaque bulletin va dans le dossier de la bonne personne, même rangé dans le mauvais dossier du Drive
  const imp = async (buf, filename, p) => (await admin('POST', `/api/import/fichier?filename=${encodeURIComponent(filename)}&path=${encodeURIComponent(p)}`, buf, 'application/octet-stream')).data;
  const bL = await imp(await pdf(['BULLETIN DE PAIE', 'Période du 01/11/2026 au 30/11/2026', 'Madame Lina TESTA', 'Net à payer 1 600,00']), 'paie novembre 2026 TESTA.pdf', 'Drive/Lina TESTA/paie novembre 2026 TESTA.pdf');
  const bP = await imp(await pdf(['BULLETIN DE PAIE', 'Période du 01/11/2026 au 30/11/2026', 'Monsieur Paul EXEMPLO', 'Net à payer 1 700,00']), 'paie novembre 2026 EXEMPLO.pdf', 'Drive/Paul EXEMPLO/paie novembre 2026 EXEMPLO.pdf');
  assert.ok(bL.stored && bP.stored);
  const owner = (id) => db.prepare('SELECT employee_id FROM documents WHERE id = ?').get(id).employee_id;
  assert.equal(owner(bL.document_id), L.id);
  assert.equal(owner(bP.document_id), P.id);
  // Document sans salarié reconnu, dans un dossier « Formation » du Drive (nom d'un dossier ouvert aux salariés) : réservé aux administrateurs
  const veh = await imp(await pdf(['CARTE GRISE', 'Vehicule utilitaire']), 'carte grise utilitaire.pdf', 'Formation/Vehicules/carte grise utilitaire.pdf');
  assert.equal(veh.company, true);

  // Chaque salarié ne voit que ses propres documents
  const mine = async (c) => (await c('GET', '/api/documents')).data.map((d) => d.id);
  assert.deepEqual(await mine(lina), [bL.document_id]);
  assert.deepEqual(await mine(paul), [bP.document_id]);
  // …même en demandant « tout » ou en devinant le numéro du document d'un autre
  assert.deepEqual(await mine((m, u) => lina(m, `${u}?scope=all`)), [bL.document_id]);
  assert.equal((await lina('GET', `/api/documents/${bP.document_id}/file`)).status, 404);
  assert.equal((await paul('GET', `/api/documents/${bL.document_id}/file`)).status, 404);
  assert.equal((await lina('GET', `/api/documents/${bL.document_id}/file`)).status, 200);
  assert.equal((await lina('POST', `/api/documents/${bP.document_id}/action`, {})).status, 404);
  assert.equal((await lina('GET', `/api/documents/${bP.document_id}/proof`)).status, 404);
  // Le responsable (manager) n'ouvre pas non plus les coffres-forts des autres
  assert.equal((await chef('GET', '/api/documents?scope=all')).status, 403);
  assert.equal((await chef('GET', `/api/documents/${bL.document_id}/file`)).status, 404);
  // Document « réservé RH » : invisible même pour le salarié concerné
  db.prepare('UPDATE documents SET hr_only = 1 WHERE id = ?').run(bL.document_id);
  assert.deepEqual(await mine(lina), []);
  assert.equal((await lina('GET', `/api/documents/${bL.document_id}/file`)).status, 404);
  db.prepare('UPDATE documents SET hr_only = 0 WHERE id = ?').run(bL.document_id);

  // Documents de l'entreprise : le document non reconnu n'apparaît pas pour les salariés ni le responsable
  for (const c of [lina, paul, chef]) {
    const ent = (await c('GET', '/api/docs-entreprise')).data;
    assert.ok(!ent.docs.some((d) => d.id === veh.id), 'document réservé aux administrateurs');
    assert.equal((await c('GET', `/api/docs-entreprise/${veh.id}/file`)).status, 404);
  }
  assert.ok((await admin('GET', '/api/docs-entreprise')).data.docs.some((d) => d.id === veh.id));
  // Pages et listes d'administration fermées aux salariés
  for (const u of ['/api/documents/verification', '/api/documents/retrouver', '/api/documents/rangements-douteux', '/api/documents/doublons', '/api/documents-corbeille', '/api/vault/folders', '/api/import/ecartes']) {
    assert.equal((await lina('GET', u)).status, 403, u);
  }
  for (const [m, u, b] of [['DELETE', `/api/documents/${bP.document_id}`], ['PUT', `/api/documents/${bP.document_id}/titre`, { title: 'x' }], ['POST', '/api/import/departs', { employee_id: P.id, exit_date: '2026-01-31' }], ['POST', '/api/documents/verification']]) {
    assert.equal((await lina(m, u, b)).status, 403, `${m} ${u}`);
  }
  assert.equal(owner(bP.document_id), P.id, 'rien n\'a bougé');

  // Document rangé avant la correction dans un dossier ouvert aux salariés (venu du gérant : sans auteur) : remis à l'abri
  const old = veh.id;
  db.prepare("UPDATE company_docs SET folder = 'Formation', uploaded_by = NULL WHERE id = ?").run(old);
  db.prepare("DELETE FROM company_doc_folders WHERE path LIKE 'Formation%'").run();
  assert.ok((await chef('GET', '/api/docs-entreprise')).data.docs.some((d) => d.id === old), 'situation d\'avant : visible du responsable');
  const rep = (await admin('POST', '/api/documents/verification')).data;
  assert.equal(rep.fixed.secured, 1);
  assert.ok(!(await chef('GET', '/api/docs-entreprise')).data.docs.some((d) => d.id === old));
  // Les dossiers « Formation » prévus pour l'équipe restent ouverts : seul ce document est déplacé à l'abri
  assert.equal(db.prepare('SELECT folder FROM company_docs WHERE id = ?').get(old).folder, 'Direction (confidentiel)/Formation');
});
