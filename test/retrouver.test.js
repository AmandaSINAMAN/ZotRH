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
  await call('POST', '/api/signup', { companyName: 'Démo', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'motdepasse123' });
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
});
