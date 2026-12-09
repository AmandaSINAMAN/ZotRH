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
const MOIS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];

test('départs jamais saisis : déduits des bulletins, proposés, annulables', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dep-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const mk = async (first, last) => (await call('POST', '/api/employees', { first_name: first, last_name: last, start_date: '2026-01-05', contract_type: 'CDI' })).data;
  const A = await mk('Lina', 'Testa'), B = await mk('Paul', 'Exemplo'), C = await mk('Rosaline', 'Bertoliano'), D = await mk('Marc', 'Zorbane');
  const up = (emp, buf, filename) => call('POST', `/api/import/fichier?filename=${encodeURIComponent(filename)}&path=${encodeURIComponent(filename)}&employee_id=${emp.id}`, buf, 'application/octet-stream');
  const slip = async (emp, m) => up(emp, await pdf(['BULLETIN DE PAIE', `Période du 01/${String(m).padStart(2, '0')}/2026 au 28/${String(m).padStart(2, '0')}/2026`, `${emp.first_name} ${emp.last_name.toUpperCase()}`, 'Net à payer 1 500,00']), `paie ${MOIS[m - 1]} 2026 ${emp.last_name}.pdf`);
  const E = await mk('Nina', 'Zorkal');
  for (let m = 1; m <= 11; m++) { await slip(A, m); await slip(E, m); } // toujours payées : restent en poste
  for (let m = 1; m <= 6; m++) await slip(B, m); // plus rien depuis juin, solde de tout compte : sortie automatique
  await up(B, await pdf(['RECU POUR SOLDE DE TOUT COMPTE', 'Paul EXEMPLO', 'Fait le 30/06/2026']), 'Solde de tout compte EXEMPLO.pdf');
  for (let m = 1; m <= 9; m++) await slip(C, m); // 2 mois sans bulletin, aucun document de fin : proposée seulement
  for (let m = 1; m <= 5; m++) await slip(D, m); // 6 mois sans bulletin : sortie automatique

  const rep = (await call('POST', '/api/documents/verification')).data;
  const emp = (e) => ({ ...db.prepare('SELECT active, exit_date, exit_auto FROM employees WHERE id = ?').get(e.id) });
  assert.deepEqual(emp(A), { active: 1, exit_date: null, exit_auto: null });
  assert.deepEqual(emp(B), { active: 0, exit_date: '2026-06-30', exit_auto: 2 });
  assert.deepEqual(emp(D), { active: 0, exit_date: '2026-05-31', exit_auto: 2 });
  assert.equal(emp(C).active, 1);
  assert.equal(rep.fixed.departures, 2);
  assert.deepEqual(rep.left.departures.map((x) => x.employee), ['Rosaline BERTOLIANO']);
  // Les mois après le départ ne sont plus des « bulletins manquants »
  const missingNames = new Set(rep.left.missing.flatMap((m) => m.names));
  assert.ok(!missingNames.has('Paul EXEMPLO') && !missingNames.has('Marc ZORBANE'));

  // Un clic : sortie enregistrée fin septembre
  const s = rep.left.departures[0];
  assert.equal((await call('POST', '/api/import/departs', { employee_id: s.id, exit_date: s.exit })).status, 200);
  assert.deepEqual(emp(C), { active: 0, exit_date: '2026-09-30', exit_auto: 2 });
  // « Toujours en poste » : annulé, plus jamais redéduit
  assert.equal((await call('POST', '/api/import/departs', { employee_id: D.id, undo: true })).status, 200);
  const rep2 = (await call('POST', '/api/documents/verification')).data;
  assert.equal(emp(D).active, 1);
  assert.ok(!rep2.left.departures.some((x) => x.id === D.id));
  // Un bulletin plus récent arrive pour une sortie déduite : retour en poste tout seul
  await slip(B, 11);
  const rep3 = (await call('POST', '/api/documents/verification')).data;
  assert.equal(emp(B).active, 1);
  assert.equal(rep3.fixed.back, 1);
});

test('départs : un bulletin mal daté ou un PDF de toute l\'équipe chez une seule personne ne fait partir personne', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dep2-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { noTimers: true, now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  await call('POST', '/api/signup', { companyName: 'DEMO Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const mk = async (first, last) => (await call('POST', '/api/employees', { first_name: first, last_name: last, start_date: '2026-01-05', contract_type: 'CDI' })).data;
  const team = [await mk('Lina', 'Testa'), await mk('Paul', 'Exemplo'), await mk('Rosaline', 'Bertoliano'), await mk('Marc', 'Zorbane')];
  const up = (emp, buf, filename) => call('POST', `/api/import/fichier?filename=${encodeURIComponent(filename)}&path=${encodeURIComponent(filename)}&employee_id=${emp.id}`, buf, 'application/octet-stream');
  const slip = async (emp, m, y = 2026) => up(emp, await pdf(['BULLETIN DE PAIE', `Période du 01/${String(m).padStart(2, '0')}/${y} au 28/${String(m).padStart(2, '0')}/${y}`, `${emp.first_name} ${emp.last_name.toUpperCase()}`, 'Net à payer 1 500,00']), `paie ${MOIS[m - 1]} ${y} ${emp.last_name}.pdf`);
  for (const e of team) for (let m = 1; m <= 6; m++) await slip(e, m);
  // De juillet à novembre, une seule personne a des bulletins (PDF mensuel de toute l'équipe rangé chez elle)
  for (let m = 7; m <= 11; m++) await slip(team[0], m);
  // Et un bulletin lu à tort en 2027
  await slip(team[1], 5, 2027);
  const rep = (await call('POST', '/api/documents/verification')).data;
  assert.equal(rep.fixed.departures, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM employees WHERE active = 1').get().n, 5);
});
