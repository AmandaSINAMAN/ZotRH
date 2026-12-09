'use strict';
process.env.ZOTRH_DATA_KEY = 'd9'.repeat(32);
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
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

test('vérification : bulletins manquants depuis l\'entrée réelle, fichiers écartés', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-rt-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  // Date d'entrée fausse sur la fiche (2024), alors que la personne n'est là que depuis octobre 2026
  const A = (await call('POST', '/api/employees', { first_name: 'Lina', last_name: 'Testa', start_date: '2024-01-08' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2026-06-01' })).data;
  const C = (await call('POST', '/api/employees', { first_name: 'Rosaline', last_name: 'Bertoliano', start_date: '2026-06-01' })).data;
  const slip = (e, m) => pdf(['BULLETIN DE PAIE', `Période du 01/${String(m).padStart(2, '0')}/2026 au 28/${String(m).padStart(2, '0')}/2026`, `${e.first_name} ${e.last_name.toUpperCase()}`, 'Net à payer 1 500,00']);
  const up = (buf, name, empId) => call('POST', `/api/import/fichier?filename=${encodeURIComponent(name)}&path=${encodeURIComponent(name)}${empId ? `&employee_id=${empId}` : ''}`, buf, 'application/octet-stream');
  for (const m of [10, 11]) assert.equal((await up(await slip(A, m), `paie ${MOIS[m - 1]} 2026 A.pdf`, A.id)).data.stored, true);
  for (const m of [6, 7, 9, 10, 11]) assert.equal((await up(await slip(B, m), `paie ${MOIS[m - 1]} 2026 B.pdf`, B.id)).data.stored, true);
  for (const m of [6, 7, 8, 9, 10, 11]) assert.equal((await up(await slip(C, m), `paie ${MOIS[m - 1]} 2026 C.pdf`, C.id)).data.stored, true);
  // Fichier jamais rangé (personne inconnue)
  assert.equal((await up(await pdf(['Note diverse']), 'scan inconnu 42.pdf')).data.stored, false);

  const rep = (await call('POST', '/api/documents/verification')).data;
  const names = rep.left.missing.flatMap((m) => m.names.map((n) => `${n}|${m.period}`));
  assert.ok(names.includes('Paul EXEMPLO|2026-08'), JSON.stringify(rep.left.missing));
  assert.ok(!names.some((n) => n.startsWith('Lina')), 'pas de faux manquants avant le premier bulletin');
  assert.equal(rep.left.entry_check.length, 1);
  assert.equal(rep.left.entry_check[0].first_slip, '2026-10');
  assert.ok(rep.left.never.some((x) => x.filename === 'scan inconnu 42.pdf'));

  // « Ne plus afficher » : le fichier disparaît de la liste, y compris après une nouvelle vérification
  await call('POST', '/api/import/ecarter', { filenames: ['scan inconnu 42.pdf'] });
  assert.ok(!(await call('GET', '/api/documents/verification')).data.report.left.never.some((x) => x.filename === 'scan inconnu 42.pdf'));
  const rep2 = (await call('POST', '/api/documents/verification')).data;
  assert.ok(!rep2.left.never.some((x) => x.filename === 'scan inconnu 42.pdf'));
  assert.equal(rep2.left.dismissed, 1);
});
