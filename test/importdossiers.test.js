'use strict';
process.env.ZOTRH_DATA_KEY = 'd4'.repeat(32);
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

test('import : un dossier « Eléments variables » n\'est pas une personne ; fausse fiche redistribuée puis supprimée', async (t) => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'zotrh-dos-'));
  process.env.ZOTRH_VAULT = vault;
  const db = openDb(':memory:');
  const server = createApp(db, { now: () => new Date('2026-12-10T08:00:00+04:00') }).listen(0);
  t.after(() => { server.close(); fs.rmSync(vault, { recursive: true, force: true }); delete process.env.ZOTRH_VAULT; });
  const base = `http://127.0.0.1:${server.address().port}`;
  let cookie = '';
  const call = async (m, u, b, type) => { const r = await fetch(base + u, { method: m, headers: { 'Content-Type': type || 'application/json', Cookie: cookie }, body: b === undefined ? undefined : type ? b : JSON.stringify(b) }); const s = r.headers.get('set-cookie'); if (s) cookie = s.split(';')[0]; return { status: r.status, data: await r.json() }; };
  const up = (buf, p, extra = '') => call('POST', `/api/import/fichier?filename=${encodeURIComponent(p.split('/').pop())}&path=${encodeURIComponent(p)}${extra}`, buf, 'application/octet-stream');
  await call('POST', '/api/signup', { companyName: 'Démo Formation', siret: '12345678900011', firstName: 'C', lastName: 'A', email: 'a@d.re', password: 'Zt-essai-2026!' });
  const A = (await call('POST', '/api/employees', { first_name: 'Léa', last_name: 'Testa', start_date: '2024-01-08' })).data;
  const B = (await call('POST', '/api/employees', { first_name: 'Paul', last_name: 'Exemplo', start_date: '2024-01-08' })).data;
  const bog = (await call('POST', '/api/employees', { first_name: 'Eléments', last_name: 'VARIABLES', start_date: '2024-01-08' })).data;

  // Le dossier « Eléments variables » est ignoré : le dossier de la personne, plus haut, et le nom du fichier l'emportent
  let r = (await up(await pdf(['Avis d arret de travail']), 'DEMO/Archive/Léa TESTA/Bulletins de paie/Eléments variables/Léa TESTA - Certificat d_arrêt 04_04_25.pdf')).data;
  assert.equal(r.stored, true, r.reason); assert.equal(r.employee_id, A.id);
  // Un dossier de site (« DEMO SUD ») n'est pas proposé comme une personne
  r = (await up(await pdf(['Document']), 'DEMO/SALARIES/DEMO SUD/Bulletins/scan.pdf')).data;
  assert.equal(r.stored, false); assert.equal(r.person, undefined);

  // Dossier qui porte le nom de l'entreprise (« AB RECRUTEMENT DEMO ») : pas une personne ; rangé dans les documents de l'entreprise
  r = (await up(await pdf(['Fiche candidat']), 'DEMO/SALARIES/AB RECRUTEMENT DEMO/Annonce.pdf')).data;
  assert.equal(r.person, undefined);
  r = (await up(await pdf(['Fiche candidat 2']), 'DEMO/SALARIES/AB RECRUTEMENT DEMO/Annonce 2.pdf', `&company_folder=${encodeURIComponent('AB RECRUTEMENT DEMO')}`)).data;
  assert.equal(r.stored, true); assert.equal(r.company, true); assert.equal(r.visibility, 'admin');

  // Fausse fiche : documents déposés dessus par erreur, remis aux bons salariés puis fiche supprimée
  await up(await pdf(['Arret']), 'x/Paul EXEMPLO - Arrêt maladie 07_2024.pdf', `&employee_id=${bog.id}`);
  await up(await pdf(['Arret 2']), 'x/Arret Testa Léa 24 au 25-08.pdf', `&employee_id=${bog.id}`);
  // Titre sans nom : le nom écrit dans le document fait foi
  await up(await pdf(['Avis d arret de travail', 'Salarie : Paul EXEMPLO']), 'x/scan_0042.pdf', `&employee_id=${bog.id}`);
  const sus = (await call('GET', '/api/employees/fiches-suspectes')).data;
  assert.deepEqual(sus.map((x) => x.id), [bog.id]); assert.equal(sus[0].docs, 3);
  assert.equal((await call('POST', `/api/employees/${A.id}/redistribuer`)).status, 400);
  const red = (await call('POST', `/api/employees/${bog.id}/redistribuer`)).data;
  assert.equal(red.moved.length, 3); assert.equal(red.left.length, 0); assert.equal(red.deleted, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM documents WHERE employee_id = ?').get(B.id).n, 2);
  assert.equal((await call('GET', '/api/employees/fiches-suspectes')).data.length, 0);
});
