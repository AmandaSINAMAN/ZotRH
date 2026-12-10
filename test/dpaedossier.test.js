'use strict';
process.env.ZOTRH_DATA_KEY = 'f2'.repeat(32);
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

test('DPAE rangée dans le dossier du salarié : plus de rappel « DPAE à faire », date lue dans le document', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dpae-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const mk = async (first, last) => (await call('POST', '/api/employees', { first_name: first, last_name: last, start_date: '2026-11-18', contract_type: 'CDI' })).data;
  const L = await mk('Lina', 'Testa'), P = await mk('Paul', 'Exemplo'), R = await mk('Rosaline', 'Bertoliano');
  const alerts = async () => ((await call('GET', '/api/alerts')).data.find((x) => /DPAE/.test(x.title)) || {}).detail || '';
  assert.match(await alerts(), /Lina Testa.*Paul Exemplo.*Rosaline Bertoliano/);
  // DPAE importée : notée faite, à la date écrite dans le document
  const r = (await call('POST', `/api/import/fichier?filename=${encodeURIComponent('DPAE TESTA.pdf')}&path=${encodeURIComponent('Lina TESTA/DPAE TESTA.pdf')}`,
    await pdf(['Declaration prealable a l embauche', 'Accuse de reception', 'Salarie : Lina TESTA', 'Date d embauche : 18/11/2026', 'Declaration effectuee le 16/11/2026']), 'application/octet-stream')).data;
  assert.equal(r.kind, 'dpae');
  let e = db.prepare('SELECT dpae_done_at, dpae_doc_id FROM employees WHERE id = ?').get(L.id);
  assert.equal(e.dpae_done_at, '2026-11-16');
  assert.equal(e.dpae_doc_id, r.document_id);
  // DPAE déjà rangée avant la correction (fiche jamais mise à jour) : plus de rappel, puis notée à la vérification
  const r2 = (await call('POST', `/api/import/fichier?filename=${encodeURIComponent('accuse dpae EXEMPLO.pdf')}&path=${encodeURIComponent('Paul EXEMPLO/accuse dpae EXEMPLO.pdf')}`,
    await pdf(['Declaration prealable a l embauche', 'Paul EXEMPLO', 'le 17/11/2026']), 'application/octet-stream')).data;
  db.prepare('UPDATE employees SET dpae_done_at = NULL, dpae_doc_id = NULL WHERE id = ?').run(P.id);
  const a = await alerts();
  assert.ok(!/Lina Testa/.test(a) && !/Paul Exemplo/.test(a), 'pas de rappel pour une DPAE rangée');
  assert.match(a, /Rosaline Bertoliano/, 'rappel gardé pour celle qui n\'a pas de DPAE');
  const rep = (await call('POST', '/api/documents/verification')).data;
  assert.equal(rep.fixed.dpae_done, 1);
  e = db.prepare('SELECT dpae_done_at, dpae_doc_id FROM employees WHERE id = ?').get(P.id);
  assert.deepEqual({ ...e }, { dpae_done_at: '2026-11-17', dpae_doc_id: r2.document_id });
});
